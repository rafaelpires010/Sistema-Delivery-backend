import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { ordenarFefo, type LoteConsumivel } from "./ordenarFefo";

const D = (n: string | number) => new Prisma.Decimal(n);

function lote(
  id: number, qtd: string | number, validade: string | null, semOrigem = false
): LoteConsumivel {
  return {
    id,
    quantidade: D(qtd),
    custoUnitario: D("0.05"),
    validade: validade ? new Date(validade) : null,
    semOrigem,
  };
}

describe("ordenarFefo", () => {
  it("ordena por validade crescente", () => {
    const r = ordenarFefo([
      lote(1, 100, "2026-09-10"),
      lote(2, 100, "2026-08-28"),
    ]);
    expect(r.map((l) => l.id)).toEqual([2, 1]);
  });

  it("lote SEM validade vai para o FIM", () => {
    // Lote sem validade nunca vence; não deve sair antes de um que está vencendo.
    const r = ordenarFefo([
      lote(1, 100, null),
      lote(2, 100, "2026-09-10"),
    ]);
    expect(r.map((l) => l.id)).toEqual([2, 1]);
  });

  it("empate de validade decide pelo id menor (compra mais antiga)", () => {
    const r = ordenarFefo([
      lote(7, 100, "2026-08-28"),
      lote(3, 100, "2026-08-28"),
    ]);
    expect(r.map((l) => l.id)).toEqual([3, 7]);
  });

  it("dois lotes sem validade decidem pelo id", () => {
    const r = ordenarFefo([lote(9, 100, null), lote(4, 100, null)]);
    expect(r.map((l) => l.id)).toEqual([4, 9]);
  });

  it("descarta lote com quantidade zero ou negativa", () => {
    const r = ordenarFefo([
      lote(1, 0, "2026-08-28"),
      lote(2, "-400", null, true),
      lote(3, 100, "2026-09-10"),
    ]);
    expect(r.map((l) => l.id)).toEqual([3]);
  });

  it("lote virtual POSITIVO participa, e sai por ultimo", () => {
    // O virtual pode ficar positivo via ajuste de inventário. Tendo
    // validade nula, é consumido depois dos lotes com validade rastreada.
    const r = ordenarFefo([
      lote(5, 200, null, true),
      lote(6, 100, "2026-09-10"),
    ]);
    expect(r.map((l) => l.id)).toEqual([6, 5]);
  });

  it("nao muta o array recebido", () => {
    const entrada = [lote(1, 100, "2026-09-10"), lote(2, 100, "2026-08-28")];
    ordenarFefo(entrada);
    expect(entrada.map((l) => l.id)).toEqual([1, 2]);
  });
});
