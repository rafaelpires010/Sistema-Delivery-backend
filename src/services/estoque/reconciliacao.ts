import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../../lib/prisma";

/** Hoje as três queries só são chamadas dentro da transação de
 * `reconciliar`; o tipo aceita as duas formas para não amarrar um
 * futuro chamador solto a abrir transação só para ler. */
type Client = PrismaClient | Prisma.TransactionClient;

/**
 * ⚠️ `saldo` e `razao` são contrato com o frontend já construído
 * (branch `feat/estoque-frontend`), que declara este mesmo tipo e
 * renderiza essas duas colunas na aba Saúde. NÃO renomear para
 * `esperado`/`encontrado` — quebraria a tela. `nivel`, `loteId` e o
 * `nome` nulo são campos novos; acrescentar é seguro, renomear não é.
 *
 * Semântica em cada nível: `saldo` é o valor ARMAZENADO (o que a tabela
 * diz); `razao` é o valor DERIVADO (o que a soma diz).
 */
export type Divergencia = {
  nivel: "LOTE" | "INSUMO" | "RAZAO";
  insumoId: number | null;
  loteId: number | null;
  nome: string | null;
  saldo: string;
  razao: string;
};

/** Formato bruto devolvido pelo `$queryRaw` — numeric chega como Decimal
 * (verificado empiricamente, mesmo padrão usado em aplicarMovimentos). */
type LinhaDivergencia = {
  nivel: "LOTE" | "INSUMO" | "RAZAO";
  insumoId: number | null;
  loteId: number | null;
  nome: string | null;
  saldo: Prisma.Decimal;
  razao: Prisma.Decimal;
};

/**
 * Nível LOTE: StockLote.quantidade == quantidadeInicial + SUM(movimentos
 * daquele lote). FULL OUTER JOIN entre StockLote e o agregado de
 * StockMovement por loteId: se o lote foi apagado por fora (violando a
 * FK) mas os movimentos que apontam para ele continuam existindo, o lado
 * esquerdo (StockLote) não tem linha — e é exatamente esse caso que um
 * JOIN comum, ou uma query que parte de FROM "StockLote", deixaria
 * escapar. Aqui ele aparece com `loteId` preenchido e `saldo` "0" (nada
 * armazenado) contra a `razao` que a soma dos movimentos ainda aponta.
 */
const QUERY_LOTE = (db: Client, tenantId: number) => db.$queryRaw<LinhaDivergencia[]>`
  SELECT
    'LOTE'::text                                          AS nivel,
    COALESCE(l."insumoId", g."insumoId")                  AS "insumoId",
    COALESCE(l.id, g."loteId")                            AS "loteId",
    i.nome                                                AS nome,
    COALESCE(l.quantidade, 0)                             AS saldo,
    COALESCE(l."quantidadeInicial", 0) + COALESCE(g.soma, 0) AS razao
  FROM (SELECT * FROM "StockLote" WHERE "tenantId" = ${tenantId}) l
  FULL OUTER JOIN (
    SELECT "loteId", "insumoId", SUM(quantidade) AS soma
    FROM "StockMovement"
    WHERE "tenantId" = ${tenantId} AND "loteId" IS NOT NULL
    GROUP BY "loteId", "insumoId"
  ) g ON g."loteId" = l.id
  LEFT JOIN "Insumo" i ON i.id = COALESCE(l."insumoId", g."insumoId")
  WHERE COALESCE(l.quantidade, 0)
     <> COALESCE(l."quantidadeInicial", 0) + COALESCE(g.soma, 0)
`;

/**
 * Nível INSUMO: Stock.quantidade == SUM(StockLote.quantidade) do insumo
 * (todos os lotes, inclusive o virtual — é assim que recalcularAgregado
 * calcula o agregado em aplicarMovimentos, então é isso que reconciliar
 * tem que reproduzir). FULL OUTER JOIN pelo mesmo motivo do nível LOTE:
 * um Stock apagado por fora não deve virar "nada para comparar, logo
 * íntegro" — ele deve aparecer com saldo "0" contra a soma dos lotes que
 * ainda existem.
 */
const QUERY_INSUMO = (db: Client, tenantId: number) => db.$queryRaw<LinhaDivergencia[]>`
  SELECT
    'INSUMO'::text                          AS nivel,
    COALESCE(s."insumoId", g."insumoId")    AS "insumoId",
    NULL::int                               AS "loteId",
    i.nome                                  AS nome,
    COALESCE(s.quantidade, 0)               AS saldo,
    COALESCE(g.soma, 0)                     AS razao
  FROM (SELECT * FROM "Stock" WHERE "tenantId" = ${tenantId}) s
  FULL OUTER JOIN (
    SELECT "insumoId", SUM(quantidade) AS soma
    FROM "StockLote"
    WHERE "tenantId" = ${tenantId}
    GROUP BY "insumoId"
  ) g ON g."insumoId" = s."insumoId"
  LEFT JOIN "Insumo" i ON i.id = COALESCE(s."insumoId", g."insumoId")
  WHERE COALESCE(s.quantidade, 0) <> COALESCE(g.soma, 0)
`;

/**
 * Nível RAZAO: Stock.quantidade == SUM(TODOS os movimentos do insumo,
 * de qualquer lote ou sem lote). Parece redundante com LOTE + INSUMO —
 * e não é.
 *
 * LOTE garante que cada lote bate com quantidadeInicial + seus próprios
 * movimentos. INSUMO garante que Stock bate com a soma dos lotes. Somando
 * as duas: Stock == SUM(quantidadeInicial de todos os lotes do insumo) +
 * SUM(movimentos COM loteId do insumo). Isso só é igual a SUM(TODOS os
 * movimentos do insumo) SE E SOMENTE SE
 *   SUM(quantidadeInicial) == SUM(movimentos COM loteId NULO)
 * — e nada além desta query verifica essa igualdade.
 *
 * ATENÇÃO ao depurar uma divergência RAZAO: quantidadeInicial NÃO é um
 * artefato congelado da migração. Ela nasceu assim, mas hoje também é
 * escrita em tempo de execução: aplicarReversaoSemLote() incrementa
 * quantidadeInicial do lote virtual junto com quantidade, porque o
 * movimento que ela grava carrega loteId NULO de propósito (reversão de
 * venda da era pré-lote). Os dois lados desta igualdade sobem juntos, e é
 * isso que a mantém fechada. Seu significado exato hoje é "saldo cuja
 * procedência não cabe num loteId de StockMovement" — o que inclui a
 * história migrada E essas reversões.
 *
 * A origem: a
 * migração que introduziu lote (20260827115615_estoque_lote) deu a cada
 * lote migrado quantidadeInicial = Stock.quantidade da era pré-lote,
 * exatamente porque os movimentos antigos não podiam ser backfilled com
 * loteId (o trigger append-only recusa). Se aquele cálculo da migração
 * estivesse errado para algum insumo, LOTE e INSUMO fechariam do mesmo
 * jeito — o erro está "fora" das duas, na quantidadeInicial em si — e só
 * RAZAO, que reconstrói o saldo puramente a partir do razão bruto,
 * acusaria. Não remover.
 */
const QUERY_RAZAO = (db: Client, tenantId: number) => db.$queryRaw<LinhaDivergencia[]>`
  SELECT
    'RAZAO'::text                           AS nivel,
    COALESCE(s."insumoId", g."insumoId")    AS "insumoId",
    NULL::int                               AS "loteId",
    i.nome                                  AS nome,
    COALESCE(s.quantidade, 0)               AS saldo,
    COALESCE(g.soma, 0)                     AS razao
  FROM (SELECT * FROM "Stock" WHERE "tenantId" = ${tenantId}) s
  FULL OUTER JOIN (
    SELECT "insumoId", SUM(quantidade) AS soma
    FROM "StockMovement"
    WHERE "tenantId" = ${tenantId}
    GROUP BY "insumoId"
  ) g ON g."insumoId" = s."insumoId"
  LEFT JOIN "Insumo" i ON i.id = COALESCE(s."insumoId", g."insumoId")
  WHERE COALESCE(s.quantidade, 0) <> COALESCE(g.soma, 0)
`;

/**
 * Verifica as três invariantes do estoque em lote (LOTE, INSUMO, RAZAO —
 * ver comentário de QUERY_RAZAO para por que as três, não duas).
 *
 * Comparação exata, sem tolerância — só possível porque as colunas são
 * numeric (Decimal), não double. Com Float seria necessário um epsilon,
 * e uma divergência real menor que o epsilon passaria despercebida.
 *
 * As três queries rodam na mesma transação, em REPEATABLE READ, para que
 * uma escrita concorrente entre elas não crie uma divergência fantasma —
 * cada query vê a mesma foto do banco.
 *
 * Retorna a lista de divergências. Lista vazia = estoque íntegro.
 * NUNCA corrige automaticamente: reconciliar apenas relata. Sobrescrever
 * o saldo apagaria a evidência do bug e faria o sistema voltar a parecer
 * certo enquanto continua errando. A correção é decisão humana e entra
 * no razão como AJUSTE_INVENTARIO.
 */
export async function reconciliar(tenantId: number): Promise<Divergencia[]> {
  const [lote, insumo, razao] = await prisma.$transaction(
    (tx) => Promise.all([
      QUERY_LOTE(tx, tenantId),
      QUERY_INSUMO(tx, tenantId),
      QUERY_RAZAO(tx, tenantId),
    ]),
    // O timeout padrão de transação interativa do Prisma é 5s. Três
    // FULL OUTER JOIN com agregação em um tenant grande passam disso, e
    // o estouro chega ao chamador como P2028 (500) em vez de um
    // relatório de saúde. 30s é folga para o pior caso desta rota, que é
    // administrativa e não fica no caminho do pedido.
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 30000,
    }
  );

  const linhas = [...lote, ...insumo, ...razao];

  // Serializa Decimal como string aqui, não em SQL: um cast ::text em
  // numeric(18,6) preserva a escala ("999.000000"), enquanto
  // Decimal#toString() normaliza para a representação mínima ("999") —
  // mesma convenção usada no resto do subsistema (nunca Number()).
  return linhas.map((l) => ({
    nivel: l.nivel,
    insumoId: l.insumoId,
    loteId: l.loteId,
    nome: l.nome,
    saldo: new Prisma.Decimal(l.saldo).toString(),
    razao: new Prisma.Decimal(l.razao).toString(),
  }));
}
