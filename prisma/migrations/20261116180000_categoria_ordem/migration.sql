-- Ordem de exibicao das categorias, decidida pelo lojista.
--
-- A listagem nao tinha orderBy: a ordem vinha do plano do Postgres e mudava
-- apos qualquer UPDATE. A vitrine contornava forcando "Destaques" primeiro
-- pelo nome.
ALTER TABLE "Category" ADD COLUMN "ordem" INTEGER NOT NULL DEFAULT 0;

-- Preenche preservando EXATAMENTE o que o cliente ve hoje: Destaques em
-- primeiro (a regra que a vitrine aplicava), o resto por id. Sem isso, ligar
-- a ordenacao reorganizaria o cardapio de todo mundo de uma vez.
WITH ordenadas AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY "id_tenant"
      ORDER BY (LOWER(nome) = 'destaques') DESC, id ASC
    ) AS posicao
  FROM "Category"
)
UPDATE "Category" c
SET "ordem" = o.posicao
FROM ordenadas o
WHERE c.id = o.id;

CREATE INDEX "Category_id_tenant_ordem_idx" ON "Category"("id_tenant", "ordem");
