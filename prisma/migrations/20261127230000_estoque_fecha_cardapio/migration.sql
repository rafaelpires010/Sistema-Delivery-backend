-- Quem decide se a falta de insumo tira o produto da vitrine: o lojista, nao
-- o saldo. Ver o comentario em Tenant.estoqueFechaCardapio no schema.
--
-- Default true de proposito: nenhuma loja muda de comportamento ao migrar.
-- NAO mexe em Order_Product.

ALTER TABLE "Tenant"
  ADD COLUMN "estoqueFechaCardapio" BOOLEAN NOT NULL DEFAULT true;
