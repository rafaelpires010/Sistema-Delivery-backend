import { Prisma } from "@prisma/client";
import { diasEntre, type DiaISO } from "./periodo";

/**
 * Junta tudo que mexe no caixa numa linha do tempo só.
 *
 * As quatro fontes têm donos diferentes e nenhuma delas é copiada para cá:
 *
 *   VENDA          Order         — já gravado, com data e forma de pagamento
 *   COMPRA_INSUMO  StockMovement — já gravado, com valor e fornecedor
 *   LANCAMENTO     Lancamento    — o que a loja digitou
 *   DESPESA_FIXA   calculado     — ocorrência de um molde, ainda sem linha
 *
 * Copiar qualquer uma delas para uma tabela de "movimentos financeiros"
 * criaria duas verdades para o mesmo fato — e elas divergem na primeira
 * semana em que alguém corrigir uma e esquecer a outra.
 *
 * REALIZADO E PREVISTO NÃO SE SOMAM NO MESMO NÚMERO
 *
 * O saldo de hoje é feito só do que já aconteceu. O previsto anda ao lado,
 * e a projeção é a soma dos dois — explicitamente, com nome próprio. Juntar
 * os dois num "saldo" só produziria um número que não dá para conferir com
 * o extrato do banco, que é a única coisa que o lojista pode conferir.
 */

export type TipoDeMovimento = "ENTRADA" | "SAIDA";

export type OrigemDoMovimento =
  | "VENDA"
  | "COMPRA_INSUMO"
  | "LANCAMENTO"
  | "DESPESA_FIXA";

export type MovimentoDeCaixa = {
  /** Estável entre requisições: serve de chave na tabela da tela. */
  chave: string;
  dia: DiaISO;
  tipo: TipoDeMovimento;
  origem: OrigemDoMovimento;
  descricao: string;
  /** Sempre positivo. O sinal é o `tipo`, nunca o número. */
  valor: Prisma.Decimal;
  /** O dinheiro já mexeu? `false` = ainda vai acontecer. */
  realizado: boolean;
  categoria: string | null;
  fornecedor: string | null;
  /** Taxa já descontada do valor, quando houver (venda). */
  taxa: Prisma.Decimal | null;
  /** Id na tabela de origem, para a tela conseguir abrir o detalhe. */
  referenciaId: number | null;
  /**
   * Passou pela gaveta? Pix e cartao caem na conta; so o que e `true` aqui
   * da para conferir contando cedula.
   */
  emDinheiro: boolean;
};

export type LinhaDoDia = {
  dia: DiaISO;
  entradas: string;
  saidas: string;
  saldoDoDia: string;
  /** Saldo somado desde antes do período. É a linha do gráfico. */
  saldoAcumulado: string;
  /** Daqui para frente o saldo é projeção, não extrato. */
  projetado: boolean;
};

const ZERO = new Prisma.Decimal(0);

function somar(movimentos: MovimentoDeCaixa[], tipo: TipoDeMovimento) {
  return movimentos
    .filter((m) => m.tipo === tipo)
    .reduce((acc, m) => acc.add(m.valor), ZERO);
}

export type Fluxo = {
  de: DiaISO;
  ate: DiaISO;
  /** O que havia em caixa na véspera do período. */
  saldoInicial: string;
  /** Só o que já aconteceu dentro do período. */
  entradas: string;
  saidas: string;
  saldoFinal: string;
  /** O que ainda vai acontecer dentro do período. */
  aReceber: string;
  aPagar: string;
  /** `saldoFinal` mais o previsto: é o número que antecipa aperto. */
  saldoProjetado: string;
  /** Quanto ficou pelo caminho em comissão e taxa, no período. */
  taxas: string;
  /**
   * O que deveria estar NA GAVETA no fim de `ate` — acumulado desde sempre,
   * como `saldoFinal`, e nao so o movimento do periodo.
   *
   * Nao e um recorte do saldo total: compra de insumo nao entra, porque
   * `Compra` nao guarda forma de pagamento. Quem le precisa saber disso, e
   * a tela diz.
   */
  saldoEmDinheiro: string;
  dias: LinhaDoDia[];
  movimentos: MovimentoDeCaixa[];
};

/**
 * `movimentos` traz TUDO que o tenant tem, inclusive anterior ao período: o
 * saldo inicial é a soma do que já aconteceu antes de `de`, e sem isso a
 * linha do gráfico começaria do zero todo mês, como se a loja tivesse
 * nascido no dia 1.
 */
export function montarFluxo(
  movimentos: MovimentoDeCaixa[],
  de: DiaISO,
  ate: DiaISO,
  hoje: DiaISO
): Fluxo {
  const realizados = movimentos.filter((m) => m.realizado);

  const anteriores = realizados.filter((m) => m.dia < de);
  const saldoInicial = somar(anteriores, "ENTRADA").sub(somar(anteriores, "SAIDA"));

  const noPeriodo = movimentos.filter((m) => m.dia >= de && m.dia <= ate);
  const feitos = noPeriodo.filter((m) => m.realizado);
  const previstos = noPeriodo.filter((m) => !m.realizado);

  const entradas = somar(feitos, "ENTRADA");
  const saidas = somar(feitos, "SAIDA");
  const aReceber = somar(previstos, "ENTRADA");
  const aPagar = somar(previstos, "SAIDA");

  const saldoFinal = saldoInicial.add(entradas).sub(saidas);

  // Acumulado desde o inicio, nao so o periodo: a gaveta de hoje tem o troco
  // de ontem. Somar so o periodo diria que a gaveta nasceu no dia 1.
  const dinheiroAteAgora = realizados.filter((m) => m.emDinheiro && m.dia <= ate);
  const saldoEmDinheiro = somar(dinheiroAteAgora, "ENTRADA").sub(
    somar(dinheiroAteAgora, "SAIDA")
  );

  const taxas = noPeriodo.reduce(
    (acc, m) => (m.taxa ? acc.add(m.taxa) : acc),
    ZERO
  );

  // A linha do tempo soma realizado E previsto: depois de hoje não existe
  // extrato, só projeção, e uma linha que para em hoje não responderia "dá
  // para pagar o aluguel do dia 5?". A flag `projetado` é o que permite a
  // tela desenhar esse trecho tracejado em vez de afirmá-lo.
  const porDia = new Map<DiaISO, MovimentoDeCaixa[]>();
  for (const m of noPeriodo) {
    const lista = porDia.get(m.dia);
    if (lista) lista.push(m);
    else porDia.set(m.dia, [m]);
  }

  let acumulado = saldoInicial;
  const dias: LinhaDoDia[] = diasEntre(de, ate).map((dia) => {
    const doDia = porDia.get(dia) ?? [];
    const e = somar(doDia, "ENTRADA");
    const s = somar(doDia, "SAIDA");
    acumulado = acumulado.add(e).sub(s);
    return {
      dia,
      entradas: e.toFixed(2),
      saidas: s.toFixed(2),
      saldoDoDia: e.sub(s).toFixed(2),
      saldoAcumulado: acumulado.toFixed(2),
      projetado: dia > hoje,
    };
  });

  return {
    de,
    ate,
    saldoInicial: saldoInicial.toFixed(2),
    entradas: entradas.toFixed(2),
    saidas: saidas.toFixed(2),
    saldoFinal: saldoFinal.toFixed(2),
    aReceber: aReceber.toFixed(2),
    aPagar: aPagar.toFixed(2),
    saldoProjetado: saldoFinal.add(aReceber).sub(aPagar).toFixed(2),
    taxas: taxas.toFixed(2),
    saldoEmDinheiro: saldoEmDinheiro.toFixed(2),
    dias,
    movimentos: noPeriodo.sort(
      (a, b) => a.dia.localeCompare(b.dia) || a.chave.localeCompare(b.chave)
    ),
  };
}

/**
 * Quanto cada categoria pesou no período, só do que saiu.
 *
 * Sem categoria vira "Sem categoria" em vez de sumir: uma despesa que não
 * foi classificada continua sendo dinheiro que saiu, e escondê-la faria a
 * soma das fatias não bater com o total de saídas.
 */
export function saidasPorCategoria(
  movimentos: MovimentoDeCaixa[]
): { categoria: string; valor: string }[] {
  const por = new Map<string, Prisma.Decimal>();
  for (const m of movimentos) {
    if (m.tipo !== "SAIDA") continue;
    const nome = m.categoria ?? "Sem categoria";
    por.set(nome, (por.get(nome) ?? ZERO).add(m.valor));
  }
  return [...por.entries()]
    .map(([categoria, valor]) => ({ categoria, valor: valor.toFixed(2) }))
    .sort((a, b) => Number(b.valor) - Number(a.valor));
}
