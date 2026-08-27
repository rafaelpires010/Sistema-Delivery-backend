-- Fecha um double-credit silencioso em estornarPedido: no Postgres, NULL
-- em índice único não colide com outro NULL por padrão, então uma
-- SAIDA_VENDA pré-migração (loteId NULL, nunca pôde ser backfilled - o
-- trigger append-only recusa UPDATE) permitia, sem esta correção, um
-- segundo ESTORNO_CANCELAMENTO da mesma venda passar batido pelo antigo
-- índice @@unique([orderId, insumoId, tipo, loteId]) gerado pelo Prisma
-- (default: NULLS DISTINCT), inflando o estoque em silêncio, sem violar
-- nenhuma constraint e sem a reconciliação de 3 níveis acusar nada (as
-- três invariantes continuam fechando: o "roubo" é consistente consigo
-- mesmo). Ver docs/superpowers/2026-08-25-estoque-pendencias.md para o
-- relato completo e a prova empírica.
--
-- Sozinho, este índice NÃO fecha o buraco: NULLS NOT DISTINCT só faz DOIS
-- NULLs colidirem entre si - NULL nunca colide com um valor concreto,
-- verificado empiricamente contra Postgres 16.14 antes de escrever esta
-- migration (uma linha (5,NULL) e uma linha (5,7) coexistem tranquilamente
-- sob NULLS NOT DISTINCT; só uma SEGUNDA (5,NULL) colide com a primeira).
-- O código em src/services/estoque/aplicarMovimentos.ts
-- (aplicarReversaoSemLote) foi alterado em conjunto com esta migration
-- para que a reversão de uma venda pré-lote grave loteId NULL no razão
-- (em vez de ir ao lote virtual, como um ajuste comum) - é essa mudança,
-- junto com este índice, que fecha o buraco: agora duas reversões da
-- MESMA venda pré-lote (ou uma reversão nova contra uma reversão
-- pré-migração já existente, também loteId NULL) colidem.
--
-- CREATE UNIQUE INDEX falha em qualquer banco que já contenha a corrupção
-- (duas linhas ESTORNO_CANCELAMENTO para o mesmo orderId+insumoId com
-- loteId NULL ou colidindo sob esta regra) - isso é o comportamento
-- CORRETO: o dado já está errado e precisa de um humano, não de uma
-- migration que finge que está tudo bem. Se este CREATE falhar com
-- "duplicate key value violates unique constraint" em "duplicate key
-- value violates unique constraint stock_movement_pedido_unico", investigue
-- ANTES de tentar rodar de novo:
--   SELECT "orderId", "insumoId", tipo, "loteId", COUNT(*), array_agg(id)
--   FROM "StockMovement"
--   WHERE "orderId" IS NOT NULL
--   GROUP BY "orderId", "insumoId", tipo, "loteId"
--   HAVING COUNT(*) > 1;
-- (para NULLS NOT DISTINCT, linhas com "loteId" NULL no mesmo grupo
-- também contam como duplicata, mesmo que o GROUP BY do Postgres já
-- trate NULL como um único grupo aqui - o comportamento do GROUP BY já
-- coincide com NULLS NOT DISTINCT nesse sentido). Cada grupo com
-- COUNT(*) > 1 é um estorno duplicado real: decida manualmente qual
-- linha reflete a realidade e compense a outra com um AJUSTE_INVENTARIO
-- negativo (o razão é append-only - nenhuma linha existente pode ser
-- apagada ou corrigida). NÃO rode esta migration de novo até resolver -
-- ela vai falhar de novo, e é para falhar.
--
-- NÃO SIMPLIFICAR o WHERE "orderId" IS NOT NULL: sem ele, movimentos
-- manuais (entrada avulsa, perda, ajuste - todos com orderId NULL)
-- colidiriam entre si sob NULLS NOT DISTINCT (dois NULLs em orderId
-- também colidiriam), e uma segunda PERDA legítima do mesmo insumo, sem
-- pedido associado, seria rejeitada. Regressão coberta em
-- movimentoController.test.ts / aplicarMovimentos.test.ts.
DROP INDEX IF EXISTS "StockMovement_orderId_insumoId_tipo_loteId_key";

CREATE UNIQUE INDEX stock_movement_pedido_unico
  ON "StockMovement" ("orderId","insumoId",tipo,"loteId")
  NULLS NOT DISTINCT
  WHERE "orderId" IS NOT NULL;
