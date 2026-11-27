-- Ancora de deduplicacao dos pedidos vindos do iFood.
--
-- O polling reentrega todo evento que nao recebeu acknowledgment, e o mesmo
-- PLACED pode chegar varias vezes. Sem esta coluna, cada reentrega criaria um
-- pedido novo: o operador veria o mesmo pedido duplicado na tela e o estoque
-- baixaria duas vezes.
--
-- UNIQUE e o que garante isso de fato. Checar antes de inserir nao basta: duas
-- execucoes do worker em paralelo passariam as duas pela checagem. Com o indice,
-- a segunda insercao falha no banco e o codigo trata como "ja ingerido".

ALTER TABLE "Order" ADD COLUMN "ifoodOrderId" TEXT;
CREATE UNIQUE INDEX "Order_ifoodOrderId_key" ON "Order"("ifoodOrderId");
