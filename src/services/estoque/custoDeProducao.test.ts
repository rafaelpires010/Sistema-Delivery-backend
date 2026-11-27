import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { custoUnitarioPorProduto, margem } from "./custoDeProducao";
import type { FichaDeInsumo, FichaDeProduto } from "./planejarCompra";

const D = (v: string | number) => new Prisma.Decimal(v);

const fichaProduto = (
  productId: number,
  itens: [number, string][]
): [number, FichaDeProduto] => [
  productId,
  { productId, itens: itens.map(([insumoId, q]) => ({ insumoId, quantidade: D(q) })) },
];

const fichaInsumo = (
  insumoId: number,
  rendimento: string,
  itens: [number, string][]
): [number, FichaDeInsumo] => [
  insumoId,
  {
    insumoId,
    rendimento: D(rendimento),
    itens: itens.map(([id, q]) => ({ insumoId: id, quantidade: D(q) })),
  },
];

describe("custoUnitarioPorProduto", () => {
  /** 180g de blend por hamburguer, blend a R$ 0,03/g => R$ 5,40. */
  it("multiplica a quantidade da receita pelo preco do insumo", () => {
    const [r] = custoUnitarioPorProduto(
      [1],
      new Map([fichaProduto(1, [[10, "180"]])]),
      new Map(),
      () => false,
      new Map([[10, D("0.03")]])
    );
    expect(r.custoUnitario!.toString()).toBe("5.4");
  });

  it("soma todos os insumos da receita", () => {
    const [r] = custoUnitarioPorProduto(
      [1],
      new Map([fichaProduto(1, [[10, "100"], [11, "2"]])]),
      new Map(),
      () => false,
      new Map([[10, D("0.02")], [11, D("0.50")]])
    );
    // 100 x 0,02 + 2 x 0,50 = 2 + 1 = 3
    expect(r.custoUnitario!.toString()).toBe("3");
  });

  /**
   * O custo tem de atravessar a receita do insumo produzido ate a folha, e
   * dividir pelo rendimento — senao o hamburguer sai 120x mais caro.
   */
  it("desce pela receita do insumo produzido, respeitando o rendimento", () => {
    const [r] = custoUnitarioPorProduto(
      [1],
      // 1 hamburguer usa 120g de blend
      new Map([fichaProduto(1, [[20, "120"]])]),
      // o blend rende 1000g usando 900g de patinho + 100g de costela
      new Map([fichaInsumo(20, "1000", [[30, "900"], [31, "100"]])]),
      (id) => id === 20,
      new Map([[30, D("0.04")], [31, D("0.02")]])
    );
    // 120/1000 = 0,12 execucoes => 108g patinho + 12g costela
    // 108 x 0,04 + 12 x 0,02 = 4,32 + 0,24 = 4,56
    expect(r.custoUnitario!.toString()).toBe("4.56");
  });

  /**
   * Somar zero por um insumo sem preco faria o hamburguer parecer mais barato
   * do que e — o erro que uma tela de custo existe para nao cometer.
   */
  it("insumo sem preco nao vira zero: fica listado como desconhecido", () => {
    const [r] = custoUnitarioPorProduto(
      [1],
      new Map([fichaProduto(1, [[10, "100"], [11, "5"]])]),
      new Map(),
      () => false,
      new Map([[10, D("0.02")]])
    );
    expect(r.custoUnitario!.toString()).toBe("2");
    expect(r.insumosSemPreco).toEqual([11]);
  });

  it("produto sem ficha nao tem custo, e isso e dito", () => {
    const [r] = custoUnitarioPorProduto([9], new Map(), new Map(), () => false, new Map());
    expect(r.semFicha).toBe(true);
    expect(r.custoUnitario).toBeNull();
  });

  it("calcula varios produtos de uma vez", () => {
    const r = custoUnitarioPorProduto(
      [1, 2],
      new Map([fichaProduto(1, [[10, "100"]]), fichaProduto(2, [[10, "50"]])]),
      new Map(),
      () => false,
      new Map([[10, D("0.10")]])
    );
    expect(r[0].custoUnitario!.toString()).toBe("10");
    expect(r[1].custoUnitario!.toString()).toBe("5");
  });
});

describe("margem", () => {
  /** Custa 4, vende a 10: sobram 6, que sao 60% do que entrou. */
  it("calcula sobre o preco de venda, nao sobre o custo", () => {
    const m = margem(D("4"), D("10"))!;
    expect(m.lucro.toString()).toBe("6");
    expect(m.percentual.toString()).toBe("60");
  });

  it("prejuizo aparece como lucro negativo", () => {
    const m = margem(D("12"), D("10"))!;
    expect(m.lucro.toString()).toBe("-2");
    expect(m.percentual.toString()).toBe("-20");
  });

  it("preco de venda zero nao vira divisao por zero", () => {
    expect(margem(D("4"), D("0"))).toBeNull();
  });
});
