import { describe, it, expect } from "vitest";
import { agruparEscolhas } from "./agruparEscolhas";

describe("agruparEscolhas", () => {
  it("agrupa ids repetidos somando quantidade", () => {
    expect(agruparEscolhas([7, 7, 9])).toEqual([
      { id: 7, quantidade: 2 },
      { id: 9, quantidade: 1 },
    ]);
  });

  it("agrupa objetos repetidos da loja antiga ({id, product})", () => {
    expect(
      agruparEscolhas([{ id: 7, product: { id: 1 } }, { id: 7, product: { id: 1 } }]),
    ).toEqual([{ id: 7, quantidade: 2 }]);
  });

  it("aceita o formato novo com quantidade", () => {
    expect(agruparEscolhas([{ id: 7, quantidade: 2 }])).toEqual([
      { id: 7, quantidade: 2 },
    ]);
  });

  it("aceita os dois formatos misturados e soma", () => {
    expect(
      agruparEscolhas([{ id: 7, quantidade: 2 }, 7, { id: 9 }, { id: 9, quantidade: 3 }]),
    ).toEqual([
      { id: 7, quantidade: 3 },
      { id: 9, quantidade: 4 },
    ]);
  });

  it("ignora entrada sem id", () => {
    expect(
      agruparEscolhas([null, undefined, {}, { quantidade: 2 }, "x", { id: "abc" }, 7]),
    ).toEqual([{ id: 7, quantidade: 1 }]);
  });

  it("quantidade invalida vira 0, para a validacao recusar em vez de somar", () => {
    expect(
      agruparEscolhas([{ id: 7, quantidade: -1 }, { id: 7, quantidade: 2 }, { id: 8, quantidade: 1.5 }]),
    ).toEqual([
      { id: 7, quantidade: 0 },
      { id: 8, quantidade: 0 },
    ]);
  });
});
