-- Fator de conversao padrao do insumo: quantas unidades base vem na
-- embalagem que a loja costuma comprar.
--
-- NULO de proposito (e nao DEFAULT 1): nulo significa "ainda nao informado",
-- enquanto 1 afirma "compro na unidade base". Os insumos ja cadastrados nao
-- declararam nada, e inventar 1 para eles seria registrar uma afirmacao que
-- ninguem fez.
ALTER TABLE "Insumo" ADD COLUMN "fatorConversaoPadrao" DECIMAL(18,6);
