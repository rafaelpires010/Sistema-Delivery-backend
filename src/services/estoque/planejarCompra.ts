import { Prisma } from "@prisma/client";

/**
 * Transforma "quero produzir N de cada produto" em "compre isto".
 *
 * POR QUE NAO DA PARA REUSAR `explodirFicha`
 *
 * Aquela funcao desce UM nivel de proposito, e esta certa no que faz: vender
 * uma pizza consome "massa", nao farinha — a farinha sai do estoque no evento
 * de PRODUCAO da massa, nao na venda. Para o razao, parar na massa e o
 * comportamento correto.
 *
 * Uma lista de COMPRAS precisa do oposto. Ninguem compra massa: compra farinha
 * e fermento e faz a massa. Entao aqui a explosao e RECURSIVA e para apenas no
 * que de fato se adquire — insumo sem receita propria.
 *
 * O RENDIMENTO E O QUE TORNA ISTO NAO-TRIVIAL
 *
 * A ficha de um insumo produzido rende `rendimento` unidades, nao uma. Se a
 * receita da massa usa 1000g de farinha e rende 20 porcoes, cada porcao custa
 * 50g — `quantidade / rendimento`. Multiplicar sem dividir inflaria a compra
 * pelo fator do rendimento, que e o tipo de erro que so aparece no caixa.
 */

export type LinhaDaFicha = { insumoId: number; quantidade: Prisma.Decimal };

export type FichaDeInsumo = {
  insumoId: number;
  rendimento: Prisma.Decimal;
  itens: LinhaDaFicha[];
};

export type FichaDeProduto = {
  productId: number;
  itens: LinhaDaFicha[];
};

export type PlanoDeItem = { productId: number; quantidade: number };

export type ResultadoDaExplosao = {
  /** O que comprar, por insumo: ja somado entre todos os produtos do plano. */
  necessidade: Map<number, Prisma.Decimal>;
  /** Produtos do plano que nao tem ficha — nao entram na conta de ninguem. */
  produtosSemFicha: number[];
  /**
   * Insumos do tipo PRODUZIDO que nao tem receita cadastrada. Viram folha por
   * falta de informacao, nao por natureza: aparecem na lista como se fossem
   * comprados, e quem le precisa saber disso.
   */
  produzidosSemReceita: number[];
};

/**
 * Explode um plano de producao ate os insumos que se compra.
 *
 * `ehProduzido` e injetado em vez de lido de um registro de insumo inteiro:
 * mantem a funcao pura e testavel sem montar um Insumo completo por teste.
 */
export function explodirAteAComprar(
  plano: PlanoDeItem[],
  fichasDeProduto: Map<number, FichaDeProduto>,
  fichasDeInsumo: Map<number, FichaDeInsumo>,
  ehProduzido: (insumoId: number) => boolean
): ResultadoDaExplosao {
  const necessidade = new Map<number, Prisma.Decimal>();
  const produtosSemFicha: number[] = [];
  const produzidosSemReceita = new Set<number>();

  const somar = (insumoId: number, quantidade: Prisma.Decimal) => {
    const atual = necessidade.get(insumoId);
    necessidade.set(insumoId, atual ? atual.add(quantidade) : quantidade);
  };

  /**
   * `emCurso` e a pilha do caminho atual, nao um "ja visitei".
   *
   * Um insumo pode aparecer legitimamente em dois ramos (sal na massa e sal no
   * molho) e precisa somar nos dois. O que nao pode e aparecer DENTRO de si
   * mesmo. `detectarCiclo` ja barra isso na escrita da ficha, mas um ciclo que
   * escape por dado antigo trava o servidor — e recursao sem guarda e um jeito
   * caro de descobrir isso em producao.
   */
  const descer = (
    insumoId: number,
    quantidade: Prisma.Decimal,
    emCurso: Set<number>
  ): void => {
    const ficha = fichasDeInsumo.get(insumoId);

    // Folha: ou nao e produzido, ou e produzido e ninguem cadastrou a receita.
    if (!ehProduzido(insumoId) || !ficha || ficha.itens.length === 0) {
      if (ehProduzido(insumoId)) produzidosSemReceita.add(insumoId);
      somar(insumoId, quantidade);
      return;
    }

    if (emCurso.has(insumoId)) {
      // Ciclo: trata como folha em vez de estourar a pilha. A tela de Saude
      // e o lugar de denunciar a ficha quebrada; aqui o plano precisa sair.
      somar(insumoId, quantidade);
      return;
    }

    // Rendimento zero ou negativo nao e receita: dividir por ele produziria
    // Infinity e contaminaria a lista inteira com um numero sem sentido.
    if (ficha.rendimento.lessThanOrEqualTo(0)) {
      somar(insumoId, quantidade);
      return;
    }

    // Quantas vezes a receita precisa rodar para entregar `quantidade`.
    const execucoes = quantidade.div(ficha.rendimento);

    const caminho = new Set(emCurso).add(insumoId);
    for (const linha of ficha.itens) {
      descer(linha.insumoId, linha.quantidade.mul(execucoes), caminho);
    }
  };

  for (const item of plano) {
    if (item.quantidade <= 0) continue;

    const ficha = fichasDeProduto.get(item.productId);
    if (!ficha || ficha.itens.length === 0) {
      produtosSemFicha.push(item.productId);
      continue;
    }

    for (const linha of ficha.itens) {
      descer(linha.insumoId, linha.quantidade.mul(item.quantidade), new Set());
    }
  }

  return {
    necessidade,
    produtosSemFicha,
    produzidosSemReceita: [...produzidosSemReceita],
  };
}

export type LinhaDeCompra = {
  insumoId: number;
  necessario: Prisma.Decimal;
  saldo: Prisma.Decimal;
  /** Quanto falta comprar. Nunca negativo: sobra nao vira compra. */
  aComprar: Prisma.Decimal;
};

/**
 * Desconta o que ja esta no estoque.
 *
 * `considerarMinimo` soma o estoque minimo ao necessario: sem isso o plano
 * cobre exatamente a producao e deixa a loja em zero no dia seguinte. Fica
 * opcional porque o numero sem ele e o mais facil de conferir a mao, e numero
 * que o lojista nao consegue conferir ele nao usa.
 */
export function descontarEstoque(
  necessidade: Map<number, Prisma.Decimal>,
  saldoPorInsumo: Map<number, Prisma.Decimal>,
  minimoPorInsumo: Map<number, Prisma.Decimal>,
  considerarMinimo: boolean
): LinhaDeCompra[] {
  const linhas: LinhaDeCompra[] = [];

  for (const [insumoId, necessarioBruto] of necessidade) {
    const minimo = minimoPorInsumo.get(insumoId) ?? new Prisma.Decimal(0);
    const necessario = considerarMinimo
      ? necessarioBruto.add(minimo)
      : necessarioBruto;

    const saldo = saldoPorInsumo.get(insumoId) ?? new Prisma.Decimal(0);
    const falta = necessario.sub(saldo);

    linhas.push({
      insumoId,
      necessario,
      saldo,
      aComprar: falta.greaterThan(0) ? falta : new Prisma.Decimal(0),
    });
  }

  return linhas;
}
