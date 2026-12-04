-- Aditiva de proposito: nenhum grupo existente muda de comportamento, e a
-- versao antiga do codigo convive com a coluna.
ALTER TABLE "Complements" ADD COLUMN "destaque" BOOLEAN NOT NULL DEFAULT false;
