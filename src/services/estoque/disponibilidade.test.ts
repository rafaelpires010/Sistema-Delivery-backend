import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { produtoDisponivel } from "./disponibilidade";

const D = (n: string | number) => new Prisma.Decimal(n);

describe("produtoDisponivel", () => {
  it("produto sem ficha tecnica fica disponivel", () => {
    // Nao da para inferir estoque de algo cuja composicao ninguem cadastrou.
    // Marcar como indisponivel esconderia do cardapio todo produto que o
    // lojista ainda nao fichou — que e a maioria enquanto ele monta o sistema.
    expect(produtoDisponivel(new Map(), new Map())).toBe(true);
  });

  it("insumos com saldo suficiente deixam o produto disponivel", () => {
    const consumo = new Map([[1, D(100)], [2, D(50)]]);
    const saldo = new Map([[1, D(500)], [2, D(80)]]);

    expect(produtoDisponivel(consumo, saldo)).toBe(true);
  });

  it("um insumo insuficiente ja torna o produto indisponivel", () => {
    // Basta faltar um ingrediente para o prato nao sair da cozinha.
    const consumo = new Map([[1, D(100)], [2, D(50)]]);
    const saldo = new Map([[1, D(500)], [2, D(20)]]);

    expect(produtoDisponivel(consumo, saldo)).toBe(false);
  });

  it("saldo exatamente igual ao consumo ainda da para uma unidade", () => {
    expect(produtoDisponivel(new Map([[1, D(100)]]), new Map([[1, D(100)]]))).toBe(true);
  });

  it("saldo negativo torna indisponivel", () => {
    // O modelo permite saldo negativo (venda antes do lancamento da compra).
    // Continuar vendendo por cima disso so aprofunda o buraco.
    expect(produtoDisponivel(new Map([[1, D(1)]]), new Map([[1, D(-40)]]))).toBe(false);
  });

  it("insumo sem registro de saldo conta como zero", () => {
    // Insumo cadastrado que nunca recebeu movimento nao tem linha em Stock.
    // Tratar ausencia como disponivel deixaria vender o que nunca entrou.
    expect(produtoDisponivel(new Map([[1, D(1)]]), new Map())).toBe(false);
  });
});
