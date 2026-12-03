-- Marca a categoria financeira que representa a retirada do dono.
-- Default false: toda loja existente segue com pro-labore zero na DRE,
-- que e exatamente o numero que ela ja via antes desta coluna existir.
ALTER TABLE "CategoriaFinanceira" ADD COLUMN "proLabore" BOOLEAN NOT NULL DEFAULT false;
