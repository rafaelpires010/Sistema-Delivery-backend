-- Custo desconhecido nao e zero.
-- Produto sem ficha gravava custoUnitario = 0, e o plano reaberto exibia
-- margem de 100% sobre um custo que ninguem sabe. A coluna passa a aceitar
-- NULL, e os registros ja gravados com 0 em produto sem ficha sao corrigidos.
ALTER TABLE "PlanoItem" ALTER COLUMN "custoUnitario" DROP NOT NULL;

ALTER TABLE "PlanoItem" ADD COLUMN "custoIncompleto" BOOLEAN NOT NULL DEFAULT false;

UPDATE "PlanoItem" SET "custoUnitario" = NULL
WHERE "semFicha" = true AND "custoUnitario" = 0;
