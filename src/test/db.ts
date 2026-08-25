import { PrismaClient } from "@prisma/client";

export const prismaTest = new PrismaClient();

/**
 * Zera as tabelas de estoque entre testes.
 * TRUNCATE ... CASCADE contorna as FKs e reinicia os IDs, o que mantém
 * as asserções previsíveis. Não toca em tabelas fora do subsistema.
 */
export async function limparEstoque(): Promise<void> {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "Stock", "FichaTecnicaItem", "FichaTecnica", "Insumo" RESTART IDENTITY CASCADE`
  );
}
