-- O saldo da gaveta e outra conta que o saldo total. Ver o comentario em
-- Lancamento.emDinheiro no schema.
--
-- Default false: todo lancamento que ja existe passa a contar como banco,
-- que e o caso comum (boleto, pix, transferencia). NAO mexe em Order_Product.

ALTER TABLE "Lancamento"
  ADD COLUMN "emDinheiro" BOOLEAN NOT NULL DEFAULT false;
