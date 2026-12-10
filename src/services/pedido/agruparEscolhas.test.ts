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

  it("ignora sem contar so o que nao carrega intencao", () => {
    expect(
      agruparEscolhas([null, undefined, true, false, [], [1], {}, "", "   ", 7]),
    ).toEqual({ escolhas: [{ id: 7, quantidade: 1 }], invalidas: 0 });
  });

  it("string vazia e so espacos soltas sao ignoradas", () => {
    expect(agruparEscolhas(["", "  "])).toEqual({ escolhas: [], invalidas: 0 });
  });

  it("coerce id em string de digitos, com espacos em volta", () => {
    expect(agruparEscolhas([{ id: "7" }, 7, "7", " 7 "])).toEqual({
      escolhas: [{ id: 7, quantidade: 4 }],
      invalidas: 0,
    });
  });

  it.each([
    "abc", "7abc", "7.5", "0x7", "1e3", "+7", "-7", "0",
    { id: "abc" }, { id: "7abc" }, { id: "7.5" }, { id: "0x7" }, { id: "1e3" },
    { id: 7.5 }, { id: null }, { id: 0 }, { id: -3 }, { id: "" },
    { complementId: 7 }, { ID: 7 }, { quantidade: 2 }, { id: undefined, quantidade: 1 },
    0, -1, 99999999999, 2147483648, { id: 2147483648 }, "2147483648",
  ])("conta como invalida e nao entra: %j", (item) => {
    expect(agruparEscolhas([item, 7])).toEqual({
      escolhas: [{ id: 7, quantidade: 1 }],
      invalidas: 1,
    });
  });

  it("aceita o maior id do int4", () => {
    expect(agruparEscolhas([2147483647]).escolhas).toEqual([
      { id: 2147483647, quantidade: 1 },
    ]);
  });

  it.each(["123", "12,15", "", "  ", {}, { id: 7 }, 7, true, false])(
    "bruto que nao e array (%j) vira 1 invalida sem iterar",
    (bruto) => {
      expect(agruparEscolhas(bruto)).toEqual({ escolhas: [], invalidas: 1 });
    },
  );

  it("bruto null ou undefined e lista vazia", () => {
    expect(agruparEscolhas(null)).toEqual({ escolhas: [], invalidas: 0 });
    expect(agruparEscolhas(undefined)).toEqual({ escolhas: [], invalidas: 0 });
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
