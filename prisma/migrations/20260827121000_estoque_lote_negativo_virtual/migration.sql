-- Saldo negativo pre-existente representa estoque consumido sem cobertura,
-- que e exactamente o que o lote "sem origem" existe para guardar (spec §4.3).
-- Deixa-lo como lote real dividiria o deficit em dois baldes na proxima venda
-- sem cobertura, anulando o indice unico parcial.
UPDATE "StockLote"
SET "semOrigem" = true
WHERE quantidade < 0
  AND "semOrigem" = false
  AND NOT EXISTS (
    SELECT 1 FROM "StockLote" v
    WHERE v."insumoId" = "StockLote"."insumoId" AND v."semOrigem" = true
  );
