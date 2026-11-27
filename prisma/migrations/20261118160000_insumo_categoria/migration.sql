-- A especie do insumo: carnes, hortifruti, embalagens, limpeza.
--
-- Esta migration NAO mexe em Order_Product, pelo mesmo motivo das migrations
-- anteriores: o `migrate diff` quer trocar RESTRICT por SET NULL naquela FK
-- por drift anterior a este trabalho, e isso mudaria o que acontece com o
-- historico de pedidos quando um produto e excluido. Merece decisao propria.
--
-- Nulo em todas as linhas existentes de proposito: classificar 52 insumos no
-- lugar de quem opera a loja seria inventar dado. "Sem categoria" e um
-- estado legitimo e a tela o mostra como tal.

-- AlterTable
ALTER TABLE "Insumo" ADD COLUMN "categoria" TEXT;

-- CreateIndex
-- Para "mostre os insumos de carne" num tenant: a coluna so e consultada
-- junto do tenant, nunca sozinha.
CREATE INDEX "Insumo_tenantId_categoria_idx" ON "Insumo"("tenantId", "categoria");
