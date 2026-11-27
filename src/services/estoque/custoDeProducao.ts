import { Prisma } from "@prisma/client";
import {
  explodirAteAComprar,
  type FichaDeInsumo,
  type FichaDeProduto,
} from "./planejarCompra";

/**
 * Quanto custa produzir UMA unidade de cada produto.
 *
 * Reusa `explodirAteAComprar`, chamando-a com quantidade 1 por produto em vez
 * de uma vez com o plano inteiro. A versao agregada responde "o que comprar";
 * esta responde "quanto custa cada hamburguer", e as duas saem da mesma
 * explosao testada — sem uma segunda implementacao da regra de receita
 * aninhada e rendimento para divergir da primeira.
 *
 * PRECO DESCONHECIDO NAO E ZERO
 *
 * Insumo sem custo medio (nunca teve entrada de compra) deixa o custo do
 * produto INCOMPLETO, nao menor. Somar zero faria o hamburguer parecer mais
 * barato do que e — exatamente o erro que uma tela de custo existe para nao
 * cometer. Por isso o resultado carrega quais insumos ficaram sem preco.
 */

export type PrecoPorInsumo = Map<number, Prisma.Decimal>;

export type CustoDeProduto = {
  productId: number;
  /** `null` quando o produto nao tem ficha: nao da para custear o que nao tem receita. */
  custoUnitario: Prisma.Decimal | null;
  semFicha: boolean;
  /** Insumos usados por este produto que estao sem preco conhecido. */
  insumosSemPreco: number[];
  /**
   * Todo insumo que entra neste produto, ja explodido ate o que se compra.
   *
   * Nao e so diagnostico: quem mostra o custo precisa dizer em que ele se
   * apoia, e isso depende de olhar a ORIGEM do preco de cada um destes.
   * Recalcular a explosao do lado de fora so para descobrir a lista seria
   * repetir a conta — e arriscar repeti-la diferente.
   */
  insumosUsados: number[];
};

export function custoUnitarioPorProduto(
  productIds: number[],
  fichasDeProduto: Map<number, FichaDeProduto>,
  fichasDeInsumo: Map<number, FichaDeInsumo>,
  ehProduzido: (insumoId: number) => boolean,
  precos: PrecoPorInsumo
): CustoDeProduto[] {
  return productIds.map((productId) => {
    const explosao = explodirAteAComprar(
      [{ productId, quantidade: 1 }],
      fichasDeProduto,
      fichasDeInsumo,
      ehProduzido
    );

    if (explosao.produtosSemFicha.includes(productId)) {
      return {
        productId,
        custoUnitario: null,
        semFicha: true,
        insumosSemPreco: [],
        insumosUsados: [],
      };
    }

    let custo = new Prisma.Decimal(0);
    const semPreco: number[] = [];

    for (const [insumoId, quantidade] of explosao.necessidade) {
      const preco = precos.get(insumoId);
      if (preco === undefined) {
        semPreco.push(insumoId);
        continue;
      }
      custo = custo.add(quantidade.mul(preco));
    }

    return {
      productId,
      custoUnitario: custo,
      semFicha: false,
      insumosSemPreco: semPreco,
      insumosUsados: [...explosao.necessidade.keys()],
    };
  });
}

export type MargemDoProduto = {
  /** Lucro por unidade: preco de venda menos custo. Negativo e prejuizo. */
  lucro: Prisma.Decimal;
  /** Margem sobre o preco de venda, em pontos percentuais. */
  percentual: Prisma.Decimal;
};

/**
 * Margem sobre o PRECO DE VENDA (e nao sobre o custo).
 *
 * As duas convencoes existem e dao numeros diferentes: um item que custa 4 e
 * vende a 10 tem 60% de margem sobre a venda e 150% de markup sobre o custo.
 * A tela usa margem sobre a venda porque e a que responde "quanto de cada
 * real vendido sobra", que e a pergunta de quem planeja compra.
 */
export function margem(
  custoUnitario: Prisma.Decimal,
  precoVenda: Prisma.Decimal
): MargemDoProduto | null {
  if (precoVenda.lessThanOrEqualTo(0)) return null;
  const lucro = precoVenda.sub(custoUnitario);
  return {
    lucro,
    percentual: lucro.div(precoVenda).mul(100),
  };
}
