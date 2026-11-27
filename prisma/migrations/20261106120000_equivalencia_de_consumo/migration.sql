-- Equivalencia de consumo: "1 fatia = 25 g".
-- A cozinha pensa em fatias, o estoque guarda gramas. Sem isto, a receita do
-- Classico Ilmas dizia "1" de mussarela em gramas quando se queria 1 fatia.
-- Os dois campos andam juntos; um sem o outro nao significa nada.
ALTER TABLE "Insumo" ADD COLUMN "equivalenciaNome" TEXT;
ALTER TABLE "Insumo" ADD COLUMN "equivalenciaQuantidade" DECIMAL(18,6);

ALTER TABLE "Insumo" ADD CONSTRAINT "equivalencia_completa_ou_ausente"
  CHECK (
    ("equivalenciaNome" IS NULL AND "equivalenciaQuantidade" IS NULL)
    OR ("equivalenciaNome" IS NOT NULL AND "equivalenciaQuantidade" IS NOT NULL
        AND "equivalenciaQuantidade" > 0)
  );
