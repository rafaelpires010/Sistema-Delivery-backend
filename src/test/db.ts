import { PrismaClient } from "@prisma/client";

export const prismaTest = new PrismaClient();

/**
 * Zera as tabelas de estoque entre testes.
 * TRUNCATE ... CASCADE contorna as FKs e reinicia os IDs, o que mantém
 * as asserções previsíveis. Não toca em tabelas fora do subsistema.
 *
 * "StockLote" é nomeada explicitamente mesmo já sendo truncada de graça
 * por CASCADE a partir de "Insumo" (FK StockLote_insumoId_fkey). Deixar
 * isso implícito é frágil: uma futura edição desta lista que reordene ou
 * troque a cascata sem perceber a dependência deixaria lotes órfãos entre
 * execuções, tornando vários testes não-determinísticos silenciosamente.
 */
export async function limparEstoque(): Promise<void> {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "StockLote", "Stock", "FichaTecnicaItem", "FichaTecnica", "Insumo" RESTART IDENTITY CASCADE`
  );
}
