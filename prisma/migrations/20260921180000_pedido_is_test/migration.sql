-- Marca o pedido gerado pelo Portal do Desenvolvedor do iFood.
--
-- O pedido de teste chega pela API com itens e valores reais, e a homologação
-- exige processar vários deles pelo painel. Sem esta coluna não há como impedir
-- que virem Venda, entrem em TenantsFaturamento e baixem estoque — corrompendo
-- o financeiro do lojista com receita que nunca existiu.
--
-- DEFAULT false e NOT NULL: todo pedido que já está na base é real, e a ausência
-- da flag no payload do iFood também significa real. Nulo aqui não teria sentido
-- — "não sei se é teste" não é um estado que o sistema possa tratar.

ALTER TABLE "Order" ADD COLUMN "isTest" BOOLEAN NOT NULL DEFAULT false;
