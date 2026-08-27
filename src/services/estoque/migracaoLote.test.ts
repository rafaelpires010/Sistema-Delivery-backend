import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest } from "../../test/db";

/**
 * Cria a própria linha para o teste de imutabilidade, sem depender de
 * movimentos deixados por outros arquivos de teste (que podem já ter sido
 * truncados). Não usa limparEstoque(): este arquivo não pode truncar nada,
 * porque os outros testes daqui verificam o estado que a migração deixou.
 */
async function criarMovimentoProprio() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-migracao-lote" },
    update: {},
    create: {
      slug: "test-migracao-lote",
      nome: "Test Migracao Lote",
      main_color: "#000000",
      OnClose: false,
    },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: `Insumo Migracao ${Date.now()}`, unidadeBase: "g" },
  });
  return prismaTest.stockMovement.create({
    data: {
      tenantId: tenant.id,
      insumoId: insumo.id,
      tipo: "ENTRADA_COMPRA",
      quantidade: new Prisma.Decimal(100),
      custoUnitario: new Prisma.Decimal("0.05"),
      saldoApos: new Prisma.Decimal(100),
    },
  });
}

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
    const mov = await criarMovimentoProprio();

    // loteId ja nasce nulo (a migracao nao pode ter feito backfill, porque
    // isto e proibido) — o trigger append-only tem que recusar o UPDATE
    // mesmo assim, incondicionalmente, mesmo escrevendo o mesmo valor NULL.
    await expect(
      prismaTest.$executeRawUnsafe(
        `UPDATE "StockMovement" SET "loteId" = NULL WHERE id = ${mov.id}`
      )
    ).rejects.toThrow(/append-only/i);
  });

  it("nenhum lote com saldo negativo ficou marcado como lote real", async () => {
    // Saldo negativo pre-existente e deficit sem cobertura: tem que virar
    // (ou já nascer) lote "sem origem", nunca um lote real com custo 0.
    const negativosReais = await prismaTest.$queryRawUnsafe<
      { id: number; insumoId: number; quantidade: string }[]
    >(`
      SELECT id, "insumoId", quantidade::text FROM "StockLote"
      WHERE quantidade < 0 AND "semOrigem" = false
    `);
    expect(negativosReais).toEqual([]);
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
