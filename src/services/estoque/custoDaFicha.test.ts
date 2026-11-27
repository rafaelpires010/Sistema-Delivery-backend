import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { custoDasLinhas, totalDasLinhas } from "./custoDaFicha";
import { custoUnitarioPorProduto } from "./custoDeProducao";
import type { FichaDeInsumo, FichaDeProduto } from "./planejarCompra";

const D = (n: string | number) => new Prisma.Decimal(n);

/** Pao e mussarela se compram; blend a casa fabrica. */
const PRODUZIDOS = new Set([3]);
const ehProduzido = (id: number) => PRODUZIDOS.has(id);

/** Blend: 1.000 g de acem + 200 g de bacon rendem 1.000 g de blend. */
const fichasDeInsumo = new Map<number, FichaDeInsumo>([
  [3, {
    insumoId: 3,
    rendimento: D(1000),
    itens: [
      { insumoId: 4, quantidade: D(1000) },
      { insumoId: 5, quantidade: D(200) },
    ],
  }],
]);

const precos: Map<number, Prisma.Decimal> = new Map([
  [1, D("1.50")],      // pao, por unidade
  [2, D("0.045")],     // mussarela, por grama
  [4, D("0.04")],      // acem, por grama
  [5, D("0.03")],      // bacon, por grama
]);

const receita = [
  { insumoId: 1, quantidade: D(1) },      // 1 pao
  { insumoId: 2, quantidade: D(25) },     // 25 g de mussarela
  { insumoId: 3, quantidade: D(180) },    // 180 g de blend (produzido)
];

describe("custo de cada linha", () => {
  it("linha de insumo comprado: quantidade vezes preco", () => {
    const linhas = custoDasLinhas(receita, fichasDeInsumo, ehProduzido, precos);
    expect(linhas[0].custo!.toString()).toBe("1.5");
    expect(linhas[1].custo!.toString()).toBe("1.125");
  });

  it("LINHA PRODUZIDA DESCE PELA RECEITA DELA", () => {
    // 180 g de blend = 0,18 execucao = 180 g de acem (7,20) + 36 g de bacon
    // (1,08) = 8,28. Sem descer, a linha nao teria custo nenhum.
    const linhas = custoDasLinhas(receita, fichasDeInsumo, ehProduzido, precos);
    expect(linhas[2].custo!.toString()).toBe("8.28");
    expect(linhas[2].produzido).toBe(true);
  });

  it("a linha carrega a quantidade como ela esta na ficha", () => {
    const linhas = custoDasLinhas(receita, fichasDeInsumo, ehProduzido, precos);
    expect(linhas.map((l) => l.quantidade.toString())).toEqual(["1", "25", "180"]);
  });

  it("SEM PRECO NENHUM A LINHA E null, nao zero", () => {
    const linhas = custoDasLinhas(
      [{ insumoId: 9, quantidade: D(10) }], fichasDeInsumo, ehProduzido, precos);
    expect(linhas[0].custo).toBeNull();
    expect(linhas[0].incompleto).toBe(false);
    expect(linhas[0].semPreco).toEqual([9]);
  });

  it("linha produzida sem o preco de um ingrediente: custo parcial e declarado", () => {
    const semBacon = new Map(precos);
    semBacon.delete(5);
    const linhas = custoDasLinhas(receita, fichasDeInsumo, ehProduzido, semBacon);
    // So o acem entra: 180 g x 0,04 = 7,20 — e a linha avisa que falta.
    expect(linhas[2].custo!.toString()).toBe("7.2");
    expect(linhas[2].incompleto).toBe(true);
    expect(linhas[2].semPreco).toEqual([5]);
  });

  it("insumo produzido SEM receita e tratado como folha", () => {
    // Vira uma linha que depende do preco dele proprio — e nao tem.
    const linhas = custoDasLinhas(
      [{ insumoId: 3, quantidade: D(100) }], new Map(), ehProduzido, precos);
    expect(linhas[0].custo).toBeNull();
    expect(linhas[0].produzido).toBe(true);
  });

  it("ficha vazia nao tem linha nenhuma", () => {
    expect(custoDasLinhas([], fichasDeInsumo, ehProduzido, precos)).toEqual([]);
  });
});

describe("total das linhas", () => {
  it("soma o que tem custo", () => {
    const linhas = custoDasLinhas(receita, fichasDeInsumo, ehProduzido, precos);
    const { total, incompleto } = totalDasLinhas(linhas);
    expect(total!.toString()).toBe("10.905");
    expect(incompleto).toBe(false);
  });

  it("A SOMA DAS LINHAS FECHA COM O TOTAL DO PRODUTO", () => {
    // O ponto desta camada: a tabela e o resumo acima dela nao podem
    // discordar. Os dois saem da mesma explosao.
    const fichasDeProduto = new Map<number, FichaDeProduto>([
      [77, { productId: 77, itens: receita }],
    ]);
    const [doProduto] = custoUnitarioPorProduto(
      [77], fichasDeProduto, fichasDeInsumo, ehProduzido, precos);
    const daTabela = totalDasLinhas(
      custoDasLinhas(receita, fichasDeInsumo, ehProduzido, precos));

    expect(daTabela.total!.toString()).toBe(doProduto.custoUnitario!.toString());
  });

  it("linha sem custo faz o total virar PISO, nao sumir", () => {
    const semMussarela = new Map(precos);
    semMussarela.delete(2);
    const { total, incompleto } = totalDasLinhas(
      custoDasLinhas(receita, fichasDeInsumo, ehProduzido, semMussarela));
    // Esconder o que ja se sabe seria pior que mostrar um piso declarado.
    expect(total!.toString()).toBe("9.78");
    expect(incompleto).toBe(true);
  });

  it("nenhuma linha com custo: total null e nao zero", () => {
    const { total, incompleto } = totalDasLinhas(
      custoDasLinhas(receita, fichasDeInsumo, ehProduzido, new Map()));
    expect(total).toBeNull();
    expect(incompleto).toBe(false);
  });

  it("ficha vazia soma null", () => {
    expect(totalDasLinhas([]).total).toBeNull();
  });
});
