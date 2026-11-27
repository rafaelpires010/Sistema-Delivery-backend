-- Numero curto que o iFood mostra ao lojista e ao cliente (ex.: 5304).
--
-- Nao e o mesmo que ifoodOrderId: aquele e o UUID interno da API, este e o que
-- aparece no Gestor de Pedidos, na etiqueta e no aplicativo do cliente. Exibir
-- o nosso Order.id sequencial obrigaria o operador a traduzir entre dois
-- numeros toda vez que precisasse conferir algo com o iFood ou com o cliente.
--
-- Nulo para pedido do canal proprio, que nao tem numero do iFood.

ALTER TABLE "Order" ADD COLUMN "ifoodDisplayId" TEXT;
