-- Parametros da tela de Precificacao.
--
-- Esta migration NAO mexe em Order_Product, pelo mesmo motivo da migration
-- do financeiro: o `migrate diff` quer trocar RESTRICT por SET NULL naquela
-- FK por drift anterior a este trabalho, e isso mudaria o que acontece com
-- o historico de pedidos quando um produto e excluido. Merece decisao
-- propria.

-- CreateTable
CREATE TABLE "ParametrosDePreco" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "margemDesejada" DECIMAL(5,2) NOT NULL DEFAULT 20,
    "impostoPercentual" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "faturamentoBase" DECIMAL(18,2),
    "taxaMediaPercentual" DECIMAL(5,2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ParametrosDePreco_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ParametrosDePreco_tenantId_key" ON "ParametrosDePreco"("tenantId");

-- AddForeignKey
ALTER TABLE "ParametrosDePreco" ADD CONSTRAINT "ParametrosDePreco_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ------------------------------------------------------------------
-- Invariantes que o Prisma nao modela.
-- ------------------------------------------------------------------

-- Margem fora de 0..100 nao e margem sobre preco de venda. 100% exatos
-- significariam custo zero, que nenhum produto tem.
ALTER TABLE "ParametrosDePreco"
  ADD CONSTRAINT "parametros_margem_valida"
  CHECK ("margemDesejada" >= 0 AND "margemDesejada" < 100);

ALTER TABLE "ParametrosDePreco"
  ADD CONSTRAINT "parametros_imposto_valido"
  CHECK ("impostoPercentual" >= 0 AND "impostoPercentual" < 100);

ALTER TABLE "ParametrosDePreco"
  ADD CONSTRAINT "parametros_taxa_valida"
  CHECK ("taxaMediaPercentual" IS NULL OR ("taxaMediaPercentual" >= 0 AND "taxaMediaPercentual" < 100));

-- Faturamento base zero dividiria por zero no rateio dos fixos. Nulo
-- significa "usar o medido"; zero nao significa nada.
ALTER TABLE "ParametrosDePreco"
  ADD CONSTRAINT "parametros_faturamento_positivo"
  CHECK ("faturamentoBase" IS NULL OR "faturamentoBase" > 0);
