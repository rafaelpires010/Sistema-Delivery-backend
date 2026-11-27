-- Plano de producao com precos congelados.
--
-- O plano e um RETRATO, nao uma consulta: grava o preco usado por insumo e o
-- custo unitario que saiu disso por produto. Sem isso, abrir o plano de
-- outubro mostraria o custo de hoje, e os dois lados da comparacao "o
-- hamburguer ficou mais caro?" seriam o mesmo numero.

CREATE TYPE "PeriodoDoPlano" AS ENUM ('DIARIO', 'SEMANAL', 'MENSAL');

CREATE TABLE "PlanoDeProducao" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "nome" TEXT NOT NULL,
    "periodo" "PeriodoDoPlano" NOT NULL,
    "inicio" DATE NOT NULL,
    "observacao" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PlanoDeProducao_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PlanoItem" (
    "id" SERIAL NOT NULL,
    "planoId" INTEGER NOT NULL,
    "productId" INTEGER,
    "nomeProduto" TEXT NOT NULL,
    "quantidade" INTEGER NOT NULL,
    "custoUnitario" DECIMAL(18,6) NOT NULL,
    "precoVenda" DECIMAL(18,6),
    "semFicha" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "PlanoItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PlanoInsumo" (
    "id" SERIAL NOT NULL,
    "planoId" INTEGER NOT NULL,
    "insumoId" INTEGER,
    "nomeInsumo" TEXT NOT NULL,
    "unidadeBase" TEXT NOT NULL,
    "necessario" DECIMAL(18,6) NOT NULL,
    "custoUnitario" DECIMAL(18,6),
    "precoManual" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "PlanoInsumo_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PlanoDeProducao_tenantId_inicio_idx" ON "PlanoDeProducao"("tenantId", "inicio");
CREATE INDEX "PlanoItem_planoId_idx" ON "PlanoItem"("planoId");
CREATE INDEX "PlanoInsumo_planoId_idx" ON "PlanoInsumo"("planoId");

ALTER TABLE "PlanoDeProducao" ADD CONSTRAINT "PlanoDeProducao_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cascade: o item nao existe fora do plano.
ALTER TABLE "PlanoItem" ADD CONSTRAINT "PlanoItem_planoId_fkey"
    FOREIGN KEY ("planoId") REFERENCES "PlanoDeProducao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SetNull: excluir um produto nao pode apagar o historico de planejamento.
-- O nome fica copiado na linha justamente para o retrato sobreviver.
ALTER TABLE "PlanoItem" ADD CONSTRAINT "PlanoItem_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PlanoInsumo" ADD CONSTRAINT "PlanoInsumo_planoId_fkey"
    FOREIGN KEY ("planoId") REFERENCES "PlanoDeProducao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PlanoInsumo" ADD CONSTRAINT "PlanoInsumo_insumoId_fkey"
    FOREIGN KEY ("insumoId") REFERENCES "Insumo"("id") ON DELETE SET NULL ON UPDATE CASCADE;
