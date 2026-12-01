import { Prisma } from "@prisma/client";
import { ehDiaValido, type DiaISO } from "./periodo";

/**
 * O caixa contado não bate com o caixa calculado. E agora?
 *
 * NÃO SE SOBRESCREVE O SALDO, porque não existe saldo para sobrescrever: ele
 * é a soma de vendas, compras e lançamentos, lida na hora. Mesmo que
 * existisse uma coluna, gravar o número contado por cima apagaria a única
 * informação que importa aqui — que houve diferença, de quanto, e quando.
 *
 * Então o ajuste é um LANÇAMENTO da diferença, igual ao "Lançar ajuste" do
 * estoque. O saldo passa a bater porque o extrato ganhou uma linha que
 * explica por quê, e não porque alguém reescreveu o resultado da conta.
 *
 * O sinal sai da realidade, não da intenção: contou mais do que o sistema
 * sabia, entrou dinheiro de algum lugar (ENTRADA); contou menos, saiu
 * (SAIDA). O lojista informa um fato — "a gaveta tem isto" —, nunca um
 * lançamento.
 */

export type TipoDoAjuste = "ENTRADA" | "SAIDA";

export type Ajuste =
  | { precisa: false }
  | { precisa: true; tipo: TipoDoAjuste; valor: Prisma.Decimal };

/**
 * @param calculado o que o sistema somou até hoje
 * @param contado   o que a loja diz que tem de verdade
 */
export function calcularAjuste(
  calculado: Prisma.Decimal,
  contado: Prisma.Decimal
): Ajuste {
  const diferenca = contado.sub(calculado);

  // Já bate: não se cria lançamento de R$ 0,00. Ele não moveria saldo e
  // sujaria o extrato com uma linha que não explica nada.
  if (diferenca.isZero()) return { precisa: false };

  return {
    precisa: true,
    tipo: diferenca.greaterThan(0) ? "ENTRADA" : "SAIDA",
    // Sempre positivo: o sinal é o `tipo`, nunca o número. Mesma regra de
    // MovimentoDeCaixa, e é o que permite somar sem olhar o sinal.
    valor: diferenca.abs(),
  };
}

/**
 * QUE DIA FOI CONFERIDO.
 *
 * Nem toda contagem acontece no dia em que e digitada: fecha-se o caixa a
 * meia-noite de sabado e lanca-se na segunda. Por isso o dia e um dado, e
 * nao "agora".
 *
 * E por isso que ele muda TAMBEM o saldo de referencia, la no controller:
 * conferir a gaveta de sabado contra o saldo de segunda compararia duas
 * coisas diferentes e lancaria a diferenca errada — com toda a aparencia de
 * estar certa. O dia escolhido manda nos dois lados da conta ou em nenhum.
 */
export type DiaDaConferencia =
  | { ok: true; dia: DiaISO }
  | { ok: false; erro: string };

export function diaDaConferencia(
  bruto: unknown,
  hoje: DiaISO
): DiaDaConferencia {
  // Ausente vira hoje: e o que a rota fazia antes de existir a data, e
  // cliente antigo nao pode mudar de comportamento por omissao.
  if (bruto === undefined || bruto === null || bruto === "") {
    return { ok: true, dia: hoje };
  }

  if (!ehDiaValido(bruto)) {
    return { ok: false, erro: "Data da conferência inválida." };
  }

  // Gaveta do futuro nao existe para ser contada. E o lancamento datado
  // adiante ficaria invisivel no saldo de hoje e apareceria sozinho depois,
  // que e o jeito mais confuso possivel de errar.
  if (bruto > hoje) {
    return {
      ok: false,
      erro: "Não dá para conferir um caixa que ainda não aconteceu.",
    };
  }

  return { ok: true, dia: bruto };
}

/** Nome da categoria que recebe os ajustes, nos dois tipos. */
export const CATEGORIA_AJUSTE = "Ajuste de caixa";

/**
 * A observação guarda os dois números que geraram a diferença.
 *
 * Sem isto, daqui a três meses a linha diz "Ajuste de caixa −60,00" e não há
 * como saber se o caixa estava em 1.240 e contou-se 1.180, ou se estava em
 * 60 e contou-se zero. É a diferença entre uma correção auditável e um
 * número que apareceu.
 */
export function observacaoDoAjuste(
  calculado: Prisma.Decimal,
  contado: Prisma.Decimal,
  /** Quando os dois diferem, o ajuste foi lancado com atraso. */
  dia?: DiaISO,
  hoje?: DiaISO
): string {
  const conta =
    `Contagem informou R$ ${contado.toFixed(2)}; ` +
    `o sistema calculava R$ ${calculado.toFixed(2)}.`;

  /**
   * Retroativo se diz. A linha nasce com a data da CONTAGEM, entao sem isto
   * ela e indistinguivel de uma lancada no proprio dia — e um ajuste
   * datado para tras e exatamente o tipo de lancamento que alguem vai
   * querer explicar depois. O `created_at` guarda o fato no banco; isto o
   * poe onde se le.
   */
  if (!dia || !hoje || dia === hoje) return conta;

  return `${conta} Lançado em ${porExtenso(hoje)}.`;
}

/** "2026-11-28" -> "28/11/2026". */
function porExtenso(dia: DiaISO): string {
  const [ano, mes, d] = dia.split("-");
  return `${d}/${mes}/${ano}`;
}
