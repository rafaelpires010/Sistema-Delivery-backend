-- O preco de uma opcao DENTRO de um grupo de complementos.
--
-- NULO, e nao zero, e o default — e a diferenca e o ponto da coluna. Nulo
-- diz "use o preco do produto" e acompanha reajuste sozinho; zero diz "aqui
-- nao se cobra". Um DEFAULT 0 transformaria todo complemento ja existente
-- em brinde no instante em que esta migration rodasse.
ALTER TABLE "Complement" ADD COLUMN "precoNoGrupo" DOUBLE PRECISION;

-- Preco negativo numa opcao viraria desconto embutido por um caminho que
-- nenhuma tela mostra e que o total do pedido somaria sem avisar.
ALTER TABLE "Complement"
  ADD CONSTRAINT "complemento_preco_nao_negativo"
  CHECK ("precoNoGrupo" IS NULL OR "precoNoGrupo" >= 0);
