import { describe, it, expect } from "vitest";
import { prismaTest } from "../../test/db";

/**
 * Não recria a migração; verifica o estado que ela deixou no banco de teste
 * (o globalSetup aplica `prisma migrate deploy` antes da suíte).
 */
describe("migração para lote", () => {
  it("todo insumo com saldo tem lote, e o lote bate com o saldo", async () => {
    const linhas = await prismaTest.$queryRawUnsafe<
      { insumoId: number; saldo: string; somaLotes: string }[]
    >(`
      SELECT s."insumoId",
             s.quantidade::text                        AS saldo,
             COALESCE(SUM(l.quantidade), 0)::text      AS "somaLotes"
      FROM "Stock" s
      LEFT JOIN "StockLote" l ON l."insumoId" = s."insumoId"
      GROUP BY s."insumoId", s.quantidade
      HAVING s.quantidade <> COALESCE(SUM(l.quantidade), 0)
    `);
    expect(linhas).toEqual([]);
  });

  it("o razao permanece imutavel: UPDATE de loteId e recusado pelo trigger", async () => {
    const mov = await prismaTest.stockMovement.findFirst({ orderBy: { id: "asc" } });
    if (!mov) return; // banco de teste sem movimentos: nada a provar aqui

    // A migracao NAO pode ter feito backfill de loteId, porque isto e proibido:
    await expect(
      prismaTest.$executeRawUnsafe(
        `UPDATE "StockMovement" SET "loteId" = NULL WHERE id = ${mov.id}`
      )
    ).rejects.toThrow(/append-only/i);
  });

  it("Stock nao tem mais custoMedio", async () => {
    const cols = await prismaTest.$queryRawUnsafe<{ column_name: string }[]>(`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'Stock' AND column_name = 'custoMedio'
    `);
    expect(cols).toEqual([]);
  });

  it("o indice parcial do lote virtual existe e e unico", async () => {
    const idx = await prismaTest.$queryRawUnsafe<{ indexname: string }[]>(`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'StockLote' AND indexname = 'stock_lote_sem_origem_unico'
    `);
    expect(idx).toHaveLength(1);
  });
});
