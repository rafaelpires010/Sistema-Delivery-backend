import { PrismaClient } from "@prisma/client";

export const prismaTest = new PrismaClient();

/**
 * Zera as tabelas de estoque entre testes.
 * TRUNCATE ... CASCADE contorna as FKs e reinicia os IDs, o que mantém
 * as asserções previsíveis. Não toca em tabelas fora do subsistema.
 *
 * "Fornecedor" entra na lista porque StockLote o referencia com
 * ON DELETE RESTRICT: sem truncá-lo junto, os @@unique([tenantId, nome])
 * fazem a segunda execução da suíte falhar com colisão.
 *
 * "StockLote" é nomeada explicitamente mesmo já sendo truncada de graça
 * por CASCADE a partir de "Insumo" (FK StockLote_insumoId_fkey). Deixar
 * isso implícito é frágil: uma futura edição desta lista que reordene ou
 * troque a cascata sem perceber a dependência deixaria lotes órfãos entre
 * execuções, tornando vários testes não-determinísticos silenciosamente.
 *
 * "Compra" e "CompraItem" pelo mesmo motivo: CompraItem referencia Insumo
 * com RESTRICT, então sem elas na lista o TRUNCATE de "Insumo" falharia
 * assim que a primeira compra fosse gravada por um teste.
 */
export async function limparEstoque(): Promise<void> {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "StockLote", "Stock", "FichaTecnicaItem", "FichaTecnica", "CompraItem", "Compra", "Insumo", "Fornecedor" RESTART IDENTITY CASCADE`
  );
}
