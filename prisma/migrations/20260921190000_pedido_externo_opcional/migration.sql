-- Afrouxa dois campos que só fazem sentido para pedido nascido no nosso app.
--
-- Order_Product.id_produto: um pedido vindo do iFood pode referenciar produto
-- que nunca existiu aqui, ou que o lojista apagou do cardápio depois. Com a FK
-- obrigatória, a ingestão desse pedido falharia e a venda seria perdida — o
-- item já carrega nome, preço e quantidade desnormalizados, que é o que o
-- painel exibe. O vínculo com Product vira o que sempre foi na prática: um
-- extra útil quando existe.
--
-- Order_User.email: o iFood não fornece e-mail do cliente. Gravar string vazia
-- ou endereço inventado sujaria a base e quebraria qualquer envio futuro.

ALTER TABLE "Order_Product" ALTER COLUMN "id_produto" DROP NOT NULL;
ALTER TABLE "Order_User" ALTER COLUMN "email" DROP NOT NULL;
