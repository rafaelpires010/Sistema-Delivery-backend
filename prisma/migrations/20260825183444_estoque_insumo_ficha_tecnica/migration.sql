-- CreateEnum
CREATE TYPE "TipoMovimento" AS ENUM ('ENTRADA_COMPRA', 'SAIDA_VENDA', 'ESTORNO_CANCELAMENTO', 'PERDA', 'AJUSTE_INVENTARIO', 'PRODUCAO_CONSUMO', 'PRODUCAO_ENTRADA');

-- CreateTable
CREATE TABLE "Insumo" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "nome" TEXT NOT NULL,
    "unidadeBase" TEXT NOT NULL,
    "estoqueMinimo" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Insumo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FichaTecnica" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "productId" INTEGER,
    "insumoId" INTEGER,
    "rendimento" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FichaTecnica_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FichaTecnicaItem" (
    "id" SERIAL NOT NULL,
    "fichaId" INTEGER NOT NULL,
    "insumoId" INTEGER NOT NULL,
    "quantidade" DECIMAL(18,6) NOT NULL,

    CONSTRAINT "FichaTecnicaItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Stock" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "insumoId" INTEGER NOT NULL,
    "quantidade" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "custoMedio" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Stock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "insumoId" INTEGER NOT NULL,
    "tipo" "TipoMovimento" NOT NULL,
    "quantidade" DECIMAL(18,6) NOT NULL,
    "custoUnitario" DECIMAL(18,6) NOT NULL,
    "saldoApos" DECIMAL(18,6) NOT NULL,
    "orderId" INTEGER,
    "motivo" TEXT,
    "userTenantId" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Insumo_tenantId_idx" ON "Insumo"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Insumo_tenantId_nome_key" ON "Insumo"("tenantId", "nome");

-- CreateIndex
CREATE UNIQUE INDEX "FichaTecnica_productId_key" ON "FichaTecnica"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "FichaTecnica_insumoId_key" ON "FichaTecnica"("insumoId");

-- CreateIndex
CREATE INDEX "FichaTecnica_tenantId_idx" ON "FichaTecnica"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "FichaTecnicaItem_fichaId_insumoId_key" ON "FichaTecnicaItem"("fichaId", "insumoId");

-- CreateIndex
CREATE UNIQUE INDEX "Stock_insumoId_key" ON "Stock"("insumoId");

-- CreateIndex
CREATE INDEX "Stock_tenantId_idx" ON "Stock"("tenantId");

-- CreateIndex
CREATE INDEX "StockMovement_tenantId_insumoId_created_at_idx" ON "StockMovement"("tenantId", "insumoId", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "StockMovement_orderId_insumoId_tipo_key" ON "StockMovement"("orderId", "insumoId", "tipo");

-- AddForeignKey
ALTER TABLE "Insumo" ADD CONSTRAINT "Insumo_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FichaTecnica" ADD CONSTRAINT "FichaTecnica_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FichaTecnica" ADD CONSTRAINT "FichaTecnica_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FichaTecnica" ADD CONSTRAINT "FichaTecnica_insumoId_fkey" FOREIGN KEY ("insumoId") REFERENCES "Insumo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FichaTecnicaItem" ADD CONSTRAINT "FichaTecnicaItem_fichaId_fkey" FOREIGN KEY ("fichaId") REFERENCES "FichaTecnica"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FichaTecnicaItem" ADD CONSTRAINT "FichaTecnicaItem_insumoId_fkey" FOREIGN KEY ("insumoId") REFERENCES "Insumo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stock" ADD CONSTRAINT "Stock_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stock" ADD CONSTRAINT "Stock_insumoId_fkey" FOREIGN KEY ("insumoId") REFERENCES "Insumo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_insumoId_fkey" FOREIGN KEY ("insumoId") REFERENCES "Insumo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- O razão de estoque é imutável. Correção de lançamento se faz com
-- contra-movimento, nunca reescrevendo o histórico. Sem esta trava a
-- invariante SUM(razão) == saldo não garante nada, porque o razão
-- poderia ser reescrito para casar com um saldo errado.
CREATE OR REPLACE FUNCTION stock_movement_imutavel() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'StockMovement e append-only: % bloqueado', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_movement_append_only
  BEFORE UPDATE OR DELETE ON "StockMovement"
  FOR EACH ROW EXECUTE FUNCTION stock_movement_imutavel();
