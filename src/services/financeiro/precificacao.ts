import { Prisma } from "@prisma/client";

/**
 * De quanto custa para quanto cobrar.
 *
 * O ERRO QUE ESTE ARQUIVO EXISTE PARA NAO COMETER
 *
 * Querer 20% de margem, com 20% de custo fixo e 10% de taxa de cartao, NAO e
 * multiplicar o custo por 1,5. Cada um desses percentuais incide sobre o
 * PRECO DE VENDA, e o preco de venda e justamente o que ainda nao se sabe
 * quando a conta comeca. Somar percentuais ao custo resolve a circularidade
 * do jeito errado, e erra SEMPRE PARA MENOS:
 *
 *   custo R$ 10, percentuais somando 50%
 *   errado:  10 x 1,50 = R$ 15,00  -> sobra R$ 5,00 para cobrir R$ 7,50
 *   certo:   10 / 0,50 = R$ 20,00  -> sobra R$ 10,00, que e o que se pediu
 *
 * A diferenca entre R$ 15 e R$ 20 e a loja inteira. A forma correta divide:
 *
 *     preco = custo / (1 - fixos% - taxas% - impostos% - margem%)
 *
 * Em contabilidade isso se chama "markup divisor". E uma conta de uma linha,
 * mas e a linha que separa um preco que paga as contas de um que nao paga.
 */

const CEM = new Prisma.Decimal(100);

/**
 * Tudo que sai do preco antes de virar lucro, em pontos percentuais.
 *
 * `fixos` e a fatia do faturamento que vai para aluguel, luz, gas e folha.
 * `taxas` e o que o canal e a maquininha levam. `impostos` e o que o governo
 * leva. `margem` e o que o lojista quer que sobre.
 */
export type Percentuais = {
  fixos: Prisma.Decimal;
  taxas: Prisma.Decimal;
  impostos: Prisma.Decimal;
  margem: Prisma.Decimal;
};

export function somaDosPercentuais(p: Percentuais): Prisma.Decimal {
  return p.fixos.add(p.taxas).add(p.impostos).add(p.margem);
}

/**
 * O preco que cobre o custo e todos os percentuais, deixando a margem pedida.
 *
 * `null` quando os percentuais somam 100% ou mais: ai NAO EXISTE preco que
 * feche. O divisor seria zero ou negativo, e devolver "R$ 99.999.999" ou um
 * preco negativo seria responder com um numero onde a resposta honesta e
 * "essa combinacao e impossivel — baixe a margem ou corte custo fixo".
 */
export function precoSugerido(
  custoVariavel: Prisma.Decimal,
  p: Percentuais
): Prisma.Decimal | null {
  const divisor = CEM.sub(somaDosPercentuais(p));
  if (divisor.lessThanOrEqualTo(0)) return null;
  return custoVariavel.mul(CEM).div(divisor).toDecimalPlaces(2);
}

/**
 * Quanto sobra, de verdade, no preco que esta no cardapio hoje.
 *
 * E o inverso da conta acima, e e a pergunta que a tela responde antes de
 * sugerir qualquer coisa: "o que eu cobro hoje esta pagando as contas?".
 *
 *   margem% = 100 - fixos% - taxas% - impostos% - (custo / preco) x 100
 *
 * Pode dar NEGATIVO, e e importante que de: um preco abaixo do custo total
 * existe, e e exatamente o que esta tela precisa denunciar. Trocar o
 * negativo por zero esconderia o prejuizo justamente onde ele importa.
 */
export function margemLiquidaDoPreco(
  precoAtual: Prisma.Decimal,
  custoVariavel: Prisma.Decimal,
  p: Omit<Percentuais, "margem">
): Prisma.Decimal | null {
  // Preco zero e item que so existe como opcao dentro de outro produto: nao
  // tem margem propria, e dividir por ele daria infinito.
  if (precoAtual.lessThanOrEqualTo(0)) return null;

  const custoPercentual = custoVariavel.div(precoAtual).mul(CEM);
  return CEM.sub(p.fixos).sub(p.taxas).sub(p.impostos).sub(custoPercentual);
}

/**
 * Que fatia do faturamento os custos fixos consomem.
 *
 * `null` quando nao ha faturamento de referencia. Com faturamento zero o
 * percentual seria infinito — e um sistema que responde "os fixos sao
 * 1.000.000% do faturamento" nao esta informando nada, so assustando. A tela
 * pede o faturamento esperado nesse caso.
 */
export function percentualDeFixos(
  fixosNoMes: Prisma.Decimal,
  faturamentoNoMes: Prisma.Decimal
): Prisma.Decimal | null {
  if (faturamentoNoMes.lessThanOrEqualTo(0)) return null;
  return fixosNoMes.div(faturamentoNoMes).mul(CEM);
}

/**
 * A taxa media que as vendas de fato pagaram no periodo.
 *
 * Ponderada pelo valor, e nao media simples das regras: uma loja que vende
 * 90% pelo iFood a 27% e 10% no balcao sem taxa paga ~24% no conjunto, e a
 * media simples das duas regras diria 13,5%. O preco calculado com 13,5%
 * nao cobriria o iFood.
 */
export function taxaMediaPonderada(
  vendas: { bruto: Prisma.Decimal; taxa: Prisma.Decimal }[]
): Prisma.Decimal | null {
  if (vendas.length === 0) return null;
  const zero = new Prisma.Decimal(0);
  const bruto = vendas.reduce((a, v) => a.add(v.bruto), zero);
  if (bruto.lessThanOrEqualTo(0)) return null;
  const taxa = vendas.reduce((a, v) => a.add(v.taxa), zero);
  return taxa.div(bruto).mul(CEM);
}

export type LinhaDePreco = {
  productId: number;
  nome: string;
  categoria: string | null;
  ativo: boolean;
  precoAtual: string;
  /** `null` = sem receita ou sem preco de insumo: nao da para precificar. */
  custoVariavel: string | null;
  semFicha: boolean;
  /** O custo e um PISO: algum insumo da receita esta sem preco. */
  custoIncompleto: boolean;
  precoSugerido: string | null;
  /** Quanto sobra no preco de hoje, ja descontando fixos, taxas e impostos. */
  margemAtual: string | null;
  /** Sugerido menos atual. Positivo = esta cobrando pouco. */
  diferenca: string | null;
  /** O preco de hoje nao cobre nem o custo total: esta dando prejuizo. */
  prejuizo: boolean;
};

export function montarLinhaDePreco(
  produto: {
    productId: number;
    nome: string;
    categoria: string | null;
    ativo: boolean;
    precoAtual: Prisma.Decimal;
    custoVariavel: Prisma.Decimal | null;
    semFicha: boolean;
    custoIncompleto: boolean;
  },
  p: Percentuais
): LinhaDePreco {
  const base = {
    productId: produto.productId,
    nome: produto.nome,
    categoria: produto.categoria,
    ativo: produto.ativo,
    precoAtual: produto.precoAtual.toFixed(2),
    semFicha: produto.semFicha,
    custoIncompleto: produto.custoIncompleto,
  };

  /**
   * O custo e arredondado para centavos ANTES de entrar na conta.
   *
   * Sem isto, a tela mostra "custo R$ 1,97" e "sugerido R$ 3,35", mas quem
   * refizer a divisao a mao chega em R$ 3,34 — porque o calculo usou 1,974 e
   * a tela mostrou 1,97. E um centavo, e e exatamente o tipo de centavo que
   * faz alguem parar de confiar na tela inteira.
   *
   * A precisao perdida (quatro milesimos) e menor que o arredondamento do
   * proprio preco final, e o custo ja e uma estimativa. Entre ser quatro
   * milesimos mais exato e ser conferivel, a tela escolhe conferivel.
   */
  const custo =
    produto.custoVariavel === null ? null : produto.custoVariavel.toDecimalPlaces(2);

  if (custo === null) {
    return {
      ...base,
      custoVariavel: null,
      precoSugerido: null,
      margemAtual: null,
      diferenca: null,
      prejuizo: false,
    };
  }

  const sugerido = precoSugerido(custo, p);
  const margem = margemLiquidaDoPreco(produto.precoAtual, custo, p);

  return {
    ...base,
    custoVariavel: custo.toFixed(2),
    precoSugerido: sugerido ? sugerido.toFixed(2) : null,
    margemAtual: margem ? margem.toFixed(1) : null,
    diferenca: sugerido ? sugerido.sub(produto.precoAtual).toFixed(2) : null,
    // Margem negativa e prejuizo DEPOIS de ratear os fixos — nao e o mesmo
    // que vender abaixo do custo do insumo, e e o que importa saber.
    prejuizo: margem !== null && margem.lessThan(0),
  };
}
