-- Vínculo entre os registros locais e o catálogo do iFood.
--
-- Todas as colunas são nulas de propósito: a base já tem tenants e produtos
-- que nunca passaram pelo iFood, e um tenant que não integrou continua sem
-- merchant. Nulo aqui significa "ainda não sincronizado", não "erro".
--
-- O índice único em Tenant.ifoodMerchantId é a única regra rígida: um merchant
-- do iFood pertence a exatamente uma loja nossa. Sem isso, um erro de digitação
-- no cadastro faria os pedidos de uma loja caírem no painel de outra.

ALTER TABLE "Tenant" ADD COLUMN "ifoodMerchantId" TEXT;
CREATE UNIQUE INDEX "Tenant_ifoodMerchantId_key" ON "Tenant"("ifoodMerchantId");

ALTER TABLE "Category" ADD COLUMN "ifoodCategoryId" TEXT;

ALTER TABLE "Product" ADD COLUMN "ifoodItemId" TEXT;
ALTER TABLE "Product" ADD COLUMN "ifoodProductId" TEXT;

ALTER TABLE "Complements" ADD COLUMN "ifoodOptionGroupId" TEXT;

ALTER TABLE "Complement" ADD COLUMN "ifoodOptionId" TEXT;
