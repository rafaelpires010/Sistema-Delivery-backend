import { Prisma } from "@prisma/client";
import {
  explodirAteAComprar,
  type FichaDeInsumo,
  type LinhaDaFicha,
} from "./planejarCompra";
import type { PrecoPorInsumo } from "./custoDeProducao";

/**
 * Quanto custa CADA LINHA de uma ficha tecnica.
 *
 * POR QUE NAO DA PARA FAZER ISSO NO NAVEGADOR
 *
 * A tela tem o preco de cada insumo comprado, e para esses a conta seria
 * trivial — quantidade vezes preco. Mas uma linha pode ser um insumo
 * PRODUZIDO: "blend 180 g" nao tem preco de compra nenhum, tem uma receita
 * propria com um rendimento. Custear essa linha exige descer pela ficha dela,
 * e a ficha dela o navegador nao carrega.
 *
 * Feito la, a linha apareceria com um traco enquanto o resumo logo acima
 * mostraria o custo total do produto — completo e maior que a soma visivel.
 * Dois numeros para a mesma coisa, discordando na mesma tela.
 *
 * A LINHA E UMA RECEITA DE UM ITEM SO
 *
 * Em vez de reescrever a descida recursiva (rendimento, ciclo, produzido sem
 * receita — tudo ja resolvido e testado em `explodirAteAComprar`), cada linha
 * e explodida como se fosse uma ficha de produto de um item so. A conta e
 * exatamente a mesma que soma o total, entao a soma das linhas FECHA com o
 * total por construcao, e nao por coincidencia.
 */

export type LinhaDeCusto = {
  insumoId: number;
  quantidade: Prisma.Decimal;
  /**
   * O custo desta linha. `null` quando nada do que ela consome tem preco —
   * e isso NAO e zero: zero afirmaria que a linha sai de graca.
   */
  custo: Prisma.Decimal | null;
  /**
   * `true` quando parte do que a linha consome tem preco e parte nao. O
   * custo entao e um PISO: a linha custa aquilo ou mais.
   */
  incompleto: boolean;
  /** Os insumos, ja explodidos, que ficaram sem preco nesta linha. */
  semPreco: number[];
  /** A linha e um insumo que a casa fabrica, e foi custeada pela receita dele. */
  produzido: boolean;
  /**
   * Tudo que esta linha consome, ja explodido ate o que se compra.
   *
   * Mesma razao de `CustoDeProduto.insumosUsados`: quem mostra o custo
   * precisa dizer EM QUE ele se apoia, e isso depende de olhar a origem do
   * preco de cada folha. Sem a lista, quem exibe refaria a explosao do lado
   * de fora — e arriscaria refaze-la diferente.
   */
  insumosUsados: number[];
};

/** Id sintetico do "produto" de uma linha so — ver a docstring acima. */
const LINHA_SOZINHA = -1;

export function custoDasLinhas(
  itens: LinhaDaFicha[],
  fichasDeInsumo: Map<number, FichaDeInsumo>,
  ehProduzido: (insumoId: number) => boolean,
  precos: PrecoPorInsumo
): LinhaDeCusto[] {
  return itens.map((linha) => {
    const explosao = explodirAteAComprar(
      [{ productId: LINHA_SOZINHA, quantidade: 1 }],
      new Map([
        [LINHA_SOZINHA, { productId: LINHA_SOZINHA, itens: [linha] }],
      ]),
      fichasDeInsumo,
      ehProduzido
    );

    let custo = new Prisma.Decimal(0);
    let conhecidos = 0;
    const semPreco: number[] = [];

    for (const [insumoId, quantidade] of explosao.necessidade) {
      const preco = precos.get(insumoId);
      if (preco === undefined) {
        semPreco.push(insumoId);
        continue;
      }
      conhecidos += 1;
      custo = custo.add(quantidade.mul(preco));
    }

    return {
      insumoId: linha.insumoId,
      quantidade: linha.quantidade,
      // Nada conhecido -> null. Algo conhecido com furos -> piso.
      custo: conhecidos === 0 ? null : custo,
      incompleto: conhecidos > 0 && semPreco.length > 0,
      semPreco,
      produzido: ehProduzido(linha.insumoId),
      insumosUsados: [...explosao.necessidade.keys()],
    };
  });
}

/**
 * O total da ficha, somado DAS LINHAS.
 *
 * Soma as que tem custo e ignora as que nao tem — o que faz o total ser um
 * piso sempre que alguma faltar, e `incompleto` e quem diz isso. Devolver
 * null no total porque uma linha faltou esconderia o que ja se sabe; somar
 * zero no lugar dela mentiria para baixo. Piso declarado e a unica leitura
 * honesta das tres.
 */
export function totalDasLinhas(linhas: LinhaDeCusto[]): {
  total: Prisma.Decimal | null;
  incompleto: boolean;
} {
  let total = new Prisma.Decimal(0);
  let conhecidos = 0;
  let furos = false;

  for (const linha of linhas) {
    if (linha.custo === null) {
      furos = true;
      continue;
    }
    conhecidos += 1;
    if (linha.incompleto) furos = true;
    total = total.add(linha.custo);
  }

  return {
    total: conhecidos === 0 ? null : total,
    incompleto: conhecidos > 0 && furos,
  };
}
