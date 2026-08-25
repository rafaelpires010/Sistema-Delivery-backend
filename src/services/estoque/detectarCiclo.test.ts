import { describe, it, expect } from "vitest";
import { detectarCiclo } from "./detectarCiclo";

// grafo: insumoId -> insumoIds que a ficha DELE consome
describe("detectarCiclo", () => {
  it("detecta autorreferência direta", () => {
    // massa(1) consumindo massa(1)
    expect(detectarCiclo(1, [1], new Map())).toBe(true);
  });

  it("detecta ciclo indireto", () => {
    // massa(1) -> pre-massa(2) -> massa(1)
    const grafo = new Map<number, number[]>([[2, [1]]]);
    expect(detectarCiclo(1, [2], grafo)).toBe(true);
  });

  it("detecta ciclo em três saltos", () => {
    const grafo = new Map<number, number[]>([[2, [3]], [3, [1]]]);
    expect(detectarCiclo(1, [2], grafo)).toBe(true);
  });

  it("aceita cadeia acíclica", () => {
    // massa(1) -> farinha(2), agua(3); nenhuma delas é produzida
    expect(detectarCiclo(1, [2, 3], new Map())).toBe(false);
  });

  it("aceita insumo compartilhado por dois ramos (diamante, sem ciclo)", () => {
    // 1 -> 2, 3 ; 2 -> 4 ; 3 -> 4
    const grafo = new Map<number, number[]>([[2, [4]], [3, [4]]]);
    expect(detectarCiclo(1, [2, 3], grafo)).toBe(false);
  });
});
