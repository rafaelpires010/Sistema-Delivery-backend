import { describe, it, expect } from "vitest";
import { agruparEscolhas } from "./agruparEscolhas";

const escolhas = (bruto: unknown[]) => agruparEscolhas(bruto).escolhas;

describe("agruparEscolhas", () => {
  it("agrupa ids repetidos somando quantidade", () => {
    expect(agruparEscolhas([7, 7, 9])).toEqual({
      escolhas: [
        { id: 7, quantidade: 2 },
        { id: 9, quantidade: 1 },
      ],
      invalidas: 0,
    });
  });

  it("agrupa objetos repetidos da loja antiga ({id, product})", () => {
    expect(
      escolhas([{ id: 7, product: { id: 1 } }, { id: 7, product: { id: 1 } }]),
    ).toEqual([{ id: 7, quantidade: 2 }]);
  });

  it("aceita o formato novo com quantidade", () => {
    expect(escolhas([{ id: 7, quantidade: 2 }])).toEqual([{ id: 7, quantidade: 2 }]);
  });

  it("aceita os dois formatos misturados e soma", () => {
    expect(
      escolhas([{ id: 7, quantidade: 2 }, 7, { id: 9 }, { id: 9, quantidade: 3 }]),
    ).toEqual([
      { id: 7, quantidade: 3 },
      { id: 9, quantidade: 4 },
    ]);
  });

  it("ordena pela primeira aparicao, nao por id", () => {
    expect(escolhas([9, 7, 9])).toEqual([
      { id: 9, quantidade: 2 },
      { id: 7, quantidade: 1 },
    ]);
  });

  it("item sem nenhum id e lixo sem intencao: ignorado e NAO contado", () => {
    expect(agruparEscolhas([null, undefined, {}, { quantidade: 2 }, "abc", 7])).toEqual({
      escolhas: [{ id: 7, quantidade: 1 }],
      invalidas: 0,
    });
  });

  it("coerce id em string numerica", () => {
    expect(agruparEscolhas([{ id: "7" }, 7, "7"])).toEqual({
      escolhas: [{ id: 7, quantidade: 3 }],
      invalidas: 0,
    });
  });

  it("item com id presente mas ilegivel e contado como invalida, nunca silencioso", () => {
    const r = agruparEscolhas([
      { id: "abc" }, { id: 7.5 }, { id: null }, { id: 0 }, { id: -3 }, { id: "" }, 7,
    ]);
    expect(r.invalidas).toBe(6);
    expect(r.escolhas).toEqual([{ id: 7, quantidade: 1 }]);
  });

  it("quantidade invalida zera o id em vez de somar", () => {
    expect(
      escolhas([{ id: 7, quantidade: -1 }, { id: 7, quantidade: 2 }, { id: 8, quantidade: 1.5 }]),
    ).toEqual([
      { id: 7, quantidade: 0 },
      { id: 8, quantidade: 0 },
    ]);
  });

  it("invalida DEPOIS de valida tambem zera", () => {
    expect(escolhas([{ id: 7, quantidade: 2 }, { id: 7, quantidade: -1 }])).toEqual([
      { id: 7, quantidade: 0 },
    ]);
  });

  it("quantidade 0 depois de valida tambem zera", () => {
    expect(escolhas([{ id: 7, quantidade: 2 }, { id: 7, quantidade: 0 }])).toEqual([
      { id: 7, quantidade: 0 },
    ]);
  });

  it.each([0, null, "2"])("quantidade %j vira 0", (q) => {
    expect(escolhas([{ id: 7, quantidade: q }])).toEqual([{ id: 7, quantidade: 0 }]);
  });
});
