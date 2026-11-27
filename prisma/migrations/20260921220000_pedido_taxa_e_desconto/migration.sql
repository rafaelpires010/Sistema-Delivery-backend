-- As duas parcelas do total que hoje se perdem em todo pedido do iFood.
--
-- O payload traz cinco valores: subTotal, deliveryFee, additionalFees,
-- benefits e orderAmount. Guardavamos so tres, entao a conta nao fechava:
--   21 (subtotal) + 5 (entrega) = 26, mas o pedido custou 27.
-- Com as duas colunas:
--   subtotal + shippingPrice + taxaServico - desconto = preco
--
-- taxaServico e a taxa de servico cobrada do cliente (o iFood manda quem arca
-- com ela em `liabilities`). desconto sao os beneficios aplicados: cupom da
-- plataforma, promocao da loja.
--
-- DEFAULT 0 porque o canal proprio nao preenche nenhuma das duas hoje: pedido
-- daqui nao tem taxa de servico, e o desconto de cupom ja esta embutido no
-- preco. Nulo nao serviria — "nao sei quanto foi" nao e um estado que a
-- conciliacao possa somar.

ALTER TABLE "Order" ADD COLUMN "taxaServico" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "desconto" DOUBLE PRECISION NOT NULL DEFAULT 0;
