-- A compra de insumos como documento, no lugar dos Planos de Producao.
--
-- Esta migration NAO mexe em Order_Product, pelo mesmo motivo das
-- migrations anteriores: o `migrate diff` quer trocar RESTRICT por SET NULL
-- naquela FK por drift anterior a este trabalho, e isso mudaria o que
-- acontece com o historico de pedidos quando um produto e excluido. Merece
-- decisao propria.
--
-- OS PLANOS DE PRODUCAO SAEM COM AS TABELAS VAZIAS. Conferido antes de
-- escrever esta migration: 0 linhas em PlanoDeProducao, PlanoItem e
-- PlanoInsumo no banco de producao. A funcionalidade nunca foi usada, e
-- deixar as tabelas dormentes faria quem lesse o schema acreditar numa tela
-- que nao existe mais.

-- DropTable (filhas primeiro: as FKs apontam para PlanoDeProducao)
DROP TABLE IF EXISTS "PlanoInsumo";
DROP TABLE IF EXISTS "PlanoItem";
DROP TABLE IF EXISTS "PlanoDeProducao";

-- DropEnum
DROP TYPE IF EXISTS "PeriodoDoPlano";

-- CreateTable
CREATE TABLE "Compra" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "data" DATE NOT NULL,
    "fornecedorId" INTEGER,
    "observacao" TEXT,
    "totalInformado" DECIMAL(18,2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Compra_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompraItem" (
    "id" SERIAL NOT NULL,
    "compraId" INTEGER NOT NULL,
    "insumoId" INTEGER NOT NULL,
    "nomeInsumo" TEXT NOT NULL,
    "quantidade" DECIMAL(18,6) NOT NULL,
    "fatorConversao" DECIMAL(18,6) NOT NULL,
    "custoTotal" DECIMAL(18,2) NOT NULL,
    "custoUnitario" DECIMAL(18,6) NOT NULL,
    "validade" DATE,
    "loteId" INTEGER,

    CONSTRAINT "CompraItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Compra_tenantId_data_idx" ON "Compra"("tenantId", "data");

-- CreateIndex
CREATE UNIQUE INDEX "CompraItem_loteId_key" ON "CompraItem"("loteId");

-- CreateIndex
CREATE INDEX "CompraItem_compraId_idx" ON "CompraItem"("compraId");

-- CreateIndex
CREATE INDEX "CompraItem_insumoId_idx" ON "CompraItem"("insumoId");

-- AddForeignKey
ALTER TABLE "Compra" ADD CONSTRAINT "Compra_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Compra" ADD CONSTRAINT "Compra_fornecedorId_fkey" FOREIGN KEY ("fornecedorId") REFERENCES "Fornecedor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompraItem" ADD CONSTRAINT "CompraItem_compraId_fkey" FOREIGN KEY ("compraId") REFERENCES "Compra"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompraItem" ADD CONSTRAINT "CompraItem_insumoId_fkey" FOREIGN KEY ("insumoId") REFERENCES "Insumo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompraItem" ADD CONSTRAINT "CompraItem_loteId_fkey" FOREIGN KEY ("loteId") REFERENCES "StockLote"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ------------------------------------------------------------------
-- Invariantes que o Prisma nao modela.
-- ------------------------------------------------------------------

-- Quantidade e fator ZERO nao existem numa compra: dividir o total por zero
-- nao da custo nenhum, e uma linha de nota com quantidade zero nao e uma
-- linha de nota. Negativo seria devolucao, que e outro fato e nao entra por
-- aqui.
ALTER TABLE "CompraItem"
  ADD CONSTRAINT "compra_item_quantidade_positiva"
  CHECK ("quantidade" > 0 AND "fatorConversao" > 0);

-- Pagar zero por uma mercadoria e possivel (brinde, bonificacao); pagar
-- negativo nao e. O custo unitario segue a mesma regra porque e derivado.
ALTER TABLE "CompraItem"
  ADD CONSTRAINT "compra_item_custo_nao_negativo"
  CHECK ("custoTotal" >= 0 AND "custoUnitario" >= 0);

-- Total conferido negativo seria nota com valor negativo. `null` continua
-- permitido: e "nao conferi", que e diferente de "conferi e deu zero".
ALTER TABLE "Compra"
  ADD CONSTRAINT "compra_total_informado_nao_negativo"
  CHECK ("totalInformado" IS NULL OR "totalInformado" >= 0);
