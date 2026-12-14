-- Aditiva de proposito: coluna com default constante no PG 16 e so mudanca de
-- catalogo, sem reescrever a tabela. Todo grupo existente fica com ordem 0 e a
-- leitura desempata por id, entao nenhuma loja ve mudanca.
ALTER TABLE "Complements" ADD COLUMN "ordem" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "Complements_id_tenant_ordem_idx" ON "Complements"("id_tenant", "ordem");
