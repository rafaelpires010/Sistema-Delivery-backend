import { Prisma } from "@prisma/client";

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
  contado: Prisma.Decimal
): string {
  return (
    `Contagem informou R$ ${contado.toFixed(2)}; ` +
    `o sistema calculava R$ ${calculado.toFixed(2)}.`
  );
}
