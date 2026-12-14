import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { explodirFicha, consumoDoCarrinho } from "./explodirFicha";
import type { FichaResolvida } from "./types";

const D = (n: string | number) => new Prisma.Decimal(n);

// Produto 1 = Pizza Calabresa: 200g queijo (insumo 10), 1un caixa (insumo 20)
// Produto 2 = Queijo Extra:     50g queijo (insumo 10)
const fichas = new Map<number, FichaResolvida>([
  [1, { productId: 1, itens: [
        { insumoId: 10, quantidade: D(200) },
        { insumoId: 20, quantidade: D(1) }] }],
  [2, { productId: 2, itens: [{ insumoId: 10, quantidade: D(50) }] }],
]);

describe("explodirFicha", () => {
  it("multiplica a ficha pela quantidade", () => {
    const r = explodirFicha([{ productId: 1, quantidade: 2 }], fichas);
    expect(r.get(10)!.toString()).toBe("400");
    expect(r.get(20)!.toString()).toBe("2");
  });

  it("agrega o mesmo insumo vindo de produtos diferentes", () => {
    const r = explodirFicha(
      [{ productId: 1, quantidade: 2 }, { productId: 2, quantidade: 1 }],
      fichas
    );
    // 2 pizzas = 400g, 1 queijo extra = 50g => UM movimento de 450
    expect(r.get(10)!.toString()).toBe("450");
    expect(r.size).toBe(2);
  });

  it("ignora produto sem ficha cadastrada", () => {
    const r = explodirFicha([{ productId: 99, quantidade: 5 }], fichas);
    expect(r.size).toBe(0);
  });

  it("mantém precisão decimal, sem erro de ponto flutuante", () => {
    const f = new Map<number, FichaResolvida>([
      [1, { productId: 1, itens: [{ insumoId: 10, quantidade: D("0.1") }] }],
    ]);
    const r = explodirFicha([{ productId: 1, quantidade: 3 }], f);
    expect(r.get(10)!.toString()).toBe("0.3"); // 0.1*3 em Float daria 0.30000000000000004
  });

  it("retorna vazio para carrinho vazio", () => {
    expect(explodirFicha([], fichas).size).toBe(0);
  });
});

describe("consumoDoCarrinho", () => {
  it("converte itens simples", () => {
    const r = consumoDoCarrinho([{ product: { id: 1 }, qt: 2 }]);
    expect(r).toEqual([{ productId: 1, quantidade: 2 }]);
  });

  it("adicional multiplica pela quantidade do item", () => {
    // 2 pizzas COM queijo extra = 2 queijos extras, não 1
    const r = consumoDoCarrinho([
      { product: { id: 1, selectedComplements: [{ product: { id: 2 } }] }, qt: 2 },
    ]);
    expect(r).toEqual([
      { productId: 1, quantidade: 2 },
      { productId: 2, quantidade: 2 },
    ]);
  });

  it("lida com múltiplos adicionais no mesmo item", () => {
    const r = consumoDoCarrinho([
      { product: { id: 1, selectedComplements: [
          { product: { id: 2 } }, { product: { id: 3 } }] }, qt: 3 },
    ]);
    expect(r).toEqual([
      { productId: 1, quantidade: 3 },
      { productId: 2, quantidade: 3 },
      { productId: 3, quantidade: 3 },
    ]);
  });

  it("duas unidades de uma opcao baixam duas do insumo", () => {
    const r = consumoDoCarrinho([
      { product: { id: 1, selectedComplements: [{ product: { id: 2 }, quantidade: 2 }] }, qt: 1 },
    ]);
    expect(r).toEqual([
      { productId: 1, quantidade: 1 },
      { productId: 2, quantidade: 2 },
    ]);
  });

  it("multiplica pela quantidade do item tambem", () => {
    // 2 pizzas x 2 bacons = 4
    const r = consumoDoCarrinho([
      { product: { id: 1, selectedComplements: [{ product: { id: 2 }, quantidade: 2 }] }, qt: 2 },
    ]);
    expect(r).toEqual([
      { productId: 1, quantidade: 2 },
      { productId: 2, quantidade: 4 },
    ]);
  });

  it("id repetido sem quantidade continua somando como hoje", () => {
    // NAO-REGRESSAO DO BALCAO, com o caso real dele: ele repete o id em vez de
    // passar quantidade, E vende mais de uma unidade do produto. `qt: 1` nao
    // serviria de trava — com uma unidade as formulas erradas dao o mesmo
    // numero da certa, entao o teste passaria com a conta trocada.
    const r = consumoDoCarrinho([
      {
        product: {
          id: 1,
          selectedComplements: [{ product: { id: 2 } }, { product: { id: 2 } }],
        },
        qt: 2,
      },
    ]);
    const total = r
      .filter((x) => x.productId === 2)
      .reduce((a, x) => a + x.quantidade, 0);
    expect(total).toBe(4);
  });

  it("quantidade ausente vale 1", () => {
    const r = consumoDoCarrinho([
      { product: { id: 1, selectedComplements: [{ product: { id: 2 } }] }, qt: 3 },
    ]);
    expect(r).toEqual([
      { productId: 1, quantidade: 3 },
      { productId: 2, quantidade: 3 },
    ]);
  });
});
