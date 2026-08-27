-- CreateEnum
CREATE TYPE "TipoInsumo" AS ENUM ('MATERIA_PRIMA', 'PRODUZIDO', 'REVENDA');

-- AlterTable
ALTER TABLE "Insumo" ADD COLUMN     "codigo" TEXT,
ADD COLUMN     "tipo" "TipoInsumo" NOT NULL DEFAULT 'MATERIA_PRIMA';

-- CreateIndex
CREATE UNIQUE INDEX "Insumo_tenantId_codigo_key" ON "Insumo"("tenantId", "codigo");

-- CreateTable
CREATE TABLE "StockLote" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "insumoId" INTEGER NOT NULL,
    "quantidadeInicial" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "quantidade" DECIMAL(18,6) NOT NULL,
    "custoUnitario" DECIMAL(18,6) NOT NULL,
    "validade" TIMESTAMP(3),
    "semOrigem" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockLote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockLote_insumoId_validade_id_idx" ON "StockLote"("insumoId", "validade", "id");

-- CreateIndex
CREATE INDEX "StockLote_tenantId_idx" ON "StockLote"("tenantId");

-- AddForeignKey
ALTER TABLE "StockLote" ADD CONSTRAINT "StockLote_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLote" ADD CONSTRAINT "StockLote_insumoId_fkey" FOREIGN KEY ("insumoId") REFERENCES "Insumo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Só pode existir um lote "sem origem" por insumo, e ele é criado sob
-- concorrência. Prisma não modela índice parcial, então vem como SQL cru,
-- do mesmo jeito que o trigger append-only.
CREATE UNIQUE INDEX stock_lote_sem_origem_unico
  ON "StockLote" ("insumoId") WHERE "semOrigem" = true;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "loteId" INTEGER;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_loteId_fkey" FOREIGN KEY ("loteId") REFERENCES "StockLote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- DropIndex
DROP INDEX "StockMovement_orderId_insumoId_tipo_key";

-- CreateIndex
CREATE UNIQUE INDEX "StockMovement_orderId_insumoId_tipo_loteId_key" ON "StockMovement"("orderId", "insumoId", "tipo", "loteId");

-- Um lote por insumo com saldo, carregando o custo médio vigente como custo
-- do lote. É a melhor aproximação disponível e é honesta: é literalmente o
-- custo médio daquele estoque.
--
-- quantidadeInicial recebe o mesmo valor porque loteId NÃO PODE ser
-- backfilled nos movimentos existentes: o trigger append-only recusa UPDATE.
-- É esse campo que faz a invariante fechar entre as duas eras.
INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial","quantidade",
                         "custoUnitario","validade","semOrigem","created_at","updated_at")
SELECT s."tenantId", s."insumoId", s.quantidade, s.quantidade,
       s."custoMedio", NULL, false, NOW(), NOW()
FROM "Stock" s
WHERE s.quantidade <> 0;

-- AlterTable
ALTER TABLE "Stock" DROP COLUMN "custoMedio";
