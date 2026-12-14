-- PEDIDO: a ligacao linha<->opcao vira explicita, com quantidade e preco congelado.
--
-- Escrita A MAO. O `prisma migrate diff` produz o mesmo CREATE TABLE/INDEX/FK
-- daqui, mas acrescenta um DROP+ADD de "Order_Product_id_produto_fkey"
-- (RESTRICT -> SET NULL) que e DRIFT ANTERIOR a este trabalho e muda o que
-- acontece com o historico de pedidos quando um produto e excluido. Mesma
-- decisao ja tomada em 20261117120000_financeiro_fluxo_de_caixa: nao pega
-- carona aqui.
--
-- A tabela antiga "_ComplementToOrder_Product" NAO e removida nesta
-- migration, de proposito (desenho §7.2/§7.6): o backend sobe antes da loja,
-- e num deploy rolante as instancias que ainda nao reiniciaram continuam
-- lendo e escrevendo a junção implicita. Derrubar a tabela junto com a
-- criacao da nova derrubaria o checkout dessas instancias no meio do
-- rollout. O DROP vem numa migration propria, depois que os controllers
-- escreverem e lerem "Order_Product_Complement".

-- Os dois ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY abaixo tomam SHARE ROW
-- EXCLUSIVE em "Order_Product" e em "Complement", que conflita com as escritas
-- do checkout (ROW EXCLUSIVE). A fila de locks do Postgres e FIFO: uma
-- transacao lenta segurando "Order_Product" faz o ALTER esperar, e todo
-- checkout seguinte enfileira atras dele, sem limite. Com lock_timeout, o pior
-- caso deixa de ser "checkout congelado" e passa a ser "o deploy falha limpo e
-- tenta de novo fora do pico". SET LOCAL vale porque a migration roda numa
-- transacao.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "Order_Product_Complement" (
    "id" SERIAL NOT NULL,
    "id_order_product" INTEGER NOT NULL,
    "id_complement" INTEGER NOT NULL,
    "quantidade" INTEGER NOT NULL DEFAULT 1,
    "preco_unitario" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "Order_Product_Complement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Order_Product_Complement_id_order_product_id_complement_key" ON "Order_Product_Complement"("id_order_product", "id_complement");

-- CreateIndex
-- Postgres nao indexa coluna de FK sozinho. Sem este indice, apagar um
-- complemento no painel (ON DELETE CASCADE) exigiria um seq scan nesta tabela,
-- que cresce com o historico de pedidos para sempre. O unico acima so serve a
-- direcao id_order_product; a tabela antiga indexava as duas.
CREATE INDEX "Order_Product_Complement_id_complement_idx" ON "Order_Product_Complement"("id_complement");

-- AddForeignKey
ALTER TABLE "Order_Product_Complement" ADD CONSTRAINT "Order_Product_Complement_id_order_product_fkey" FOREIGN KEY ("id_order_product") REFERENCES "Order_Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order_Product_Complement" ADD CONSTRAINT "Order_Product_Complement_id_complement_fkey" FOREIGN KEY ("id_complement") REFERENCES "Complement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Zero unidades e a negacao da razao de ser desta tabela: quantidade existe
-- para dizer QUANTAS, e uma linha que diz "0" e uma opcao que nao foi pedida.
ALTER TABLE "Order_Product_Complement"
  ADD CONSTRAINT "opcao_do_pedido_quantidade_minima"
  CHECK ("quantidade" >= 1);

-- Mesmo argumento de "complemento_preco_nao_negativo", mais forte aqui:
-- "preco_unitario" e a autoridade GRAVADA, nao um valor consultado. Negativo
-- viraria desconto embutido que nenhuma tela mostra e que o total somaria.
ALTER TABLE "Order_Product_Complement"
  ADD CONSTRAINT "opcao_do_pedido_preco_nao_negativo"
  CHECK ("preco_unitario" >= 0);

-- BACKFILL das ligacoes existentes.
--
-- ATENCAO A QUEM LE HISTORICO: a linha backfillada e um fato DIFERENTE da
-- linha futura. Futura = o que o cliente pagou. Backfillada = o que a opcao
-- custa HOJE (o desenho §7.1 autoriza isso). Nada marca quais sao quais, entao
-- quantidade * preco_unitario pode discordar de "Order"."preco" em todo pedido
-- anterior a um reajuste. REGRA: quem le historico continua usando
-- "Order"."preco" e "Order_Product"."preco_produto" como autoridade do total,
-- e NAO recalcula total antigo a partir desta tabela.
--
-- Na junção implicita do Prisma, "A" e o id de Complement e "B" o de
-- Order_Product (os nomes dos models em ordem alfabetica; ver
-- 20250610153249, que criou a tabela e as FKs com essa ordem).
--
-- quantidade = 1 e EXATO, nao aproximado: a junção implicita tem indice
-- unico em ("A","B"), entao nenhum pedido antigo pode ter tido mais de uma
-- unidade da mesma opcao numa linha.
--
-- preco_unitario = COALESCE("Complement"."precoNoGrupo", "Product"."preco"),
-- nesta ordem, e NUNCA o contrario: `precoNoGrupo` NULO significa "herda o
-- preco do produto"; `precoNoGrupo` ZERO significa "ja esta paga no combo" e
-- tem que SOBREVIVER COMO ZERO. Invertido, todo item incluso em combo seria
-- re-precificado com o preco cheio do produto em pedidos ja fechados.
--
-- O JOIN com "Product" nao perde linha: "Complement"."productId" e NOT NULL
-- e tem FK para "Product".
INSERT INTO "Order_Product_Complement" ("id_order_product", "id_complement", "quantidade", "preco_unitario")
SELECT j."B", j."A", 1, COALESCE(c."precoNoGrupo", p."preco")
FROM "_ComplementToOrder_Product" j
JOIN "Complement" c ON c."id" = j."A"
JOIN "Product" p ON p."id" = c."productId";

-- Conferencia do backfill DENTRO da migration: se o INSERT acima deixar de
-- copiar alguma ligacao, a migration falha e volta atras inteira, em vez de
-- deixar pedidos sem opcao em silencio.
DO $$
DECLARE
  antigas BIGINT;
  novas BIGINT;
BEGIN
  SELECT COUNT(*) INTO antigas FROM "_ComplementToOrder_Product";
  SELECT COUNT(*) INTO novas FROM "Order_Product_Complement";
  IF antigas <> novas THEN
    RAISE EXCEPTION 'Backfill incompleto: % ligacoes antigas, % linhas novas', antigas, novas;
  END IF;
END $$;
