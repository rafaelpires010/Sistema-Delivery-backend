-- Preco de custo informado a mao, por unidade base. Opcional.
-- Preenche a lacuna de quem ainda nao registrou compras: sem lote, o custo
-- medio e zero e nada consegue ser custeado. Nulo = nao informado, que e
-- diferente de zero.
ALTER TABLE "Insumo" ADD COLUMN "custoInformado" DECIMAL(18,6);

ALTER TABLE "Insumo" ADD CONSTRAINT "custo_informado_positivo"
  CHECK ("custoInformado" IS NULL OR "custoInformado" > 0);
