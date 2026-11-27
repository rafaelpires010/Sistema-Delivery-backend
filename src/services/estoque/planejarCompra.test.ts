import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  descontarEstoque,
  explodirAteAComprar,
  type FichaDeInsumo,
  type FichaDeProduto,
} from "./planejarCompra";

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

const nenhumProduzido = () => false;

describe("explodirAteAComprar", () => {
  it("multiplica a receita pela quantidade planejada", () => {
    const r = explodirAteAComprar(
      [{ productId: 1, quantidade: 100 }],
      new Map([fichaProduto(1, [[10, "80"], [11, "1"]])]),
      new Map(),
      nenhumProduzido
    );
    expect(r.necessidade.get(10)!.toString()).toBe("8000");
    expect(r.necessidade.get(11)!.toString()).toBe("100");
  });

  it("soma o mesmo insumo usado por produtos diferentes", () => {
    const r = explodirAteAComprar(
      [
        { productId: 1, quantidade: 100 },
        { productId: 2, quantidade: 50 },
      ],
      new Map([fichaProduto(1, [[10, "2"]]), fichaProduto(2, [[10, "3"]])]),
      new Map(),
      nenhumProduzido
    );
    expect(r.necessidade.get(10)!.toString()).toBe("350");
  });

  /**
   * O coracao da funcionalidade: ninguem compra blend, compra patinho. A lista
   * tem de descer ate a folha.
   */
  it("desce pela receita de um insumo produzido ate o que se compra", () => {
    const r = explodirAteAComprar(
      [{ productId: 1, quantidade: 100 }],
      // cada hamburguer usa 180g de blend
      new Map([fichaProduto(1, [[20, "180"]])]),
      // a receita do blend rende 1000g e usa 800g de patinho + 200g de bacon
      new Map([fichaInsumo(20, "1000", [[30, "800"], [31, "200"]])]),
      (id) => id === 20
    );
    // 100 x 180g = 18000g de blend => 18 execucoes da receita
    expect(r.necessidade.get(30)!.toString()).toBe("14400"); // 18 x 800
    expect(r.necessidade.get(31)!.toString()).toBe("3600"); // 18 x 200
    // o intermediario NAO entra: nao se compra blend
    expect(r.necessidade.has(20)).toBe(false);
  });

  /**
   * Erro que so apareceria no caixa: ignorar o rendimento infla a compra pelo
   * fator inteiro da receita.
   */
  it("divide pelo rendimento em vez de multiplicar direto", () => {
    const comRendimento = explodirAteAComprar(
      [{ productId: 1, quantidade: 1 }],
      new Map([fichaProduto(1, [[20, "100"]])]),
      new Map([fichaInsumo(20, "10", [[30, "50"]])]),
      (id) => id === 20
    );
    // 100 de blend / rendimento 10 = 10 execucoes x 50 = 500
    expect(comRendimento.necessidade.get(30)!.toString()).toBe("500");
  });

  it("desce mais de um nivel", () => {
    const r = explodirAteAComprar(
      [{ productId: 1, quantidade: 10 }],
      new Map([fichaProduto(1, [[20, "2"]])]),
      new Map([
        fichaInsumo(20, "1", [[21, "3"]]),
        fichaInsumo(21, "1", [[30, "5"]]),
      ]),
      (id) => id === 20 || id === 21
    );
    expect(r.necessidade.get(30)!.toString()).toBe("300"); // 10 x 2 x 3 x 5
  });

  /** Sal na massa e sal no molho somam; nao e ciclo. */
  it("o mesmo insumo em dois ramos soma", () => {
    const r = explodirAteAComprar(
      [{ productId: 1, quantidade: 1 }],
      new Map([fichaProduto(1, [[20, "1"], [21, "1"]])]),
      new Map([
        fichaInsumo(20, "1", [[30, "7"]]),
        fichaInsumo(21, "1", [[30, "3"]]),
      ]),
      (id) => id === 20 || id === 21
    );
    expect(r.necessidade.get(30)!.toString()).toBe("10");
  });

  /** Ficha quebrada nao pode travar o servidor. */
  it("ciclo vira folha em vez de estourar a pilha", () => {
    const r = explodirAteAComprar(
      [{ productId: 1, quantidade: 1 }],
      new Map([fichaProduto(1, [[20, "1"]])]),
      new Map([
        fichaInsumo(20, "1", [[21, "1"]]),
        fichaInsumo(21, "1", [[20, "1"]]),
      ]),
      (id) => id === 20 || id === 21
    );
    expect(r.necessidade.size).toBeGreaterThan(0);
  });

  it("rendimento zero nao vira divisao por zero", () => {
    const r = explodirAteAComprar(
      [{ productId: 1, quantidade: 1 }],
      new Map([fichaProduto(1, [[20, "5"]])]),
      new Map([fichaInsumo(20, "0", [[30, "1"]])]),
      (id) => id === 20
    );
    expect(r.necessidade.get(20)!.toString()).toBe("5");
    expect(r.necessidade.get(30)).toBeUndefined();
  });

  /**
   * Produto sem ficha nao consome nada. Sem denunciar isso, o lojista planeja
   * 100 de um produto que nao entra na conta e descobre no fogao.
   */
  it("denuncia produto sem ficha em vez de ignorar em silencio", () => {
    const r = explodirAteAComprar(
      [
        { productId: 1, quantidade: 100 },
        { productId: 2, quantidade: 100 },
      ],
      new Map([fichaProduto(1, [[10, "1"]])]),
      new Map(),
      nenhumProduzido
    );
    expect(r.produtosSemFicha).toEqual([2]);
  });

  it("denuncia insumo produzido sem receita, que vira folha por falta de dado", () => {
    const r = explodirAteAComprar(
      [{ productId: 1, quantidade: 1 }],
      new Map([fichaProduto(1, [[20, "1"]])]),
      new Map(),
      (id) => id === 20
    );
    expect(r.produzidosSemReceita).toEqual([20]);
    expect(r.necessidade.get(20)!.toString()).toBe("1");
  });

  it("quantidade zero ou negativa nao entra no plano", () => {
    const r = explodirAteAComprar(
      [
        { productId: 1, quantidade: 0 },
        { productId: 1, quantidade: -5 },
      ],
      new Map([fichaProduto(1, [[10, "1"]])]),
      new Map(),
      nenhumProduzido
    );
    expect(r.necessidade.size).toBe(0);
  });
});

describe("descontarEstoque", () => {
  it("subtrai o saldo do necessario", () => {
    const [linha] = descontarEstoque(
      new Map([[10, D("1000")]]),
      new Map([[10, D("300")]]),
      new Map(),
      false
    );
    expect(linha.aComprar.toString()).toBe("700");
  });

  /** Sobra nao vira compra negativa. */
  it("saldo maior que o necessario zera a compra", () => {
    const [linha] = descontarEstoque(
      new Map([[10, D("100")]]),
      new Map([[10, D("500")]]),
      new Map(),
      false
    );
    expect(linha.aComprar.toString()).toBe("0");
  });

  it("insumo sem saldo registrado conta como zero", () => {
    const [linha] = descontarEstoque(new Map([[10, D("50")]]), new Map(), new Map(), false);
    expect(linha.aComprar.toString()).toBe("50");
  });

  /** Saldo negativo aumenta a compra: o buraco tambem precisa ser coberto. */
  it("saldo negativo soma a compra", () => {
    const [linha] = descontarEstoque(
      new Map([[10, D("100")]]),
      new Map([[10, D("-20")]]),
      new Map(),
      false
    );
    expect(linha.aComprar.toString()).toBe("120");
  });

  it("com minimo ligado, compra tambem para repor a margem", () => {
    const [linha] = descontarEstoque(
      new Map([[10, D("100")]]),
      new Map([[10, D("0")]]),
      new Map([[10, D("30")]]),
      true
    );
    expect(linha.aComprar.toString()).toBe("130");
  });

  it("com minimo desligado, a margem nao entra", () => {
    const [linha] = descontarEstoque(
      new Map([[10, D("100")]]),
      new Map([[10, D("0")]]),
      new Map([[10, D("30")]]),
      false
    );
    expect(linha.aComprar.toString()).toBe("100");
  });
});
