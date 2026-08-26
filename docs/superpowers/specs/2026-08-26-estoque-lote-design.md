# Estoque por Lote com Validade (FEFO)

**Data:** 2026-08-26
**Repo:** `Sistema-Delivery-backend`
**Base:** branch `feat/estoque-ficha-tecnica` (20 commits, não mergeada)
**Status:** design aprovado, aguardando plano de implementação

## 1. Objetivo

Substituir o saldo agregado por insumo por **saldo por lote**, onde cada compra
gera um lote com quantidade, custo e validade próprios, e a saída consome
primeiro o lote que vence antes (FEFO).

Junto: classificar o insumo em matéria-prima, produzido ou revenda, e dar-lhe um
código (SKU).

### 1.1 Isto reverte uma decisão anterior — deliberadamente

A spec de 2026-08-25 (`2026-08-25-estoque-ficha-tecnica-design.md`, §2) registrou
a escolha de **saldo agregado + custo médio ponderado**, explicitamente sem lote,
sem FIFO e sem validade por lote. Todo o subsistema foi construído nessa premissa.

O usuário decidiu mudar. Esta spec é a nova autoridade para tudo que ela cobre;
a anterior permanece válida no que não é contradito aqui (razão append-only,
ficha técnica, venda nunca bloqueada, decimal exato).

### 1.2 O que sai de cena

- `Stock.custoMedio` — o custo passa a ser o do lote consumido.
- `src/services/estoque/custoMedio.ts` e seus 6 testes — código sem chamador.
  Removidos, não deixados órfãos.
- `@@unique([orderId, insumoId, tipo])` — substituída (ver §4.2).

## 2. Escopo desta spec

Este é o **bloco 1 de três**, decompostos por dependência estrita:

| Bloco | Conteúdo | Depende de |
|---|---|---|
| **1 (esta spec)** | Modelo de lote, FEFO, validade, `tipo`, `codigo` | — |
| 2 | `valorEmEstoque`, `coberturaDias`, `ultimaMovimentacao`, vínculo automático de revenda | 1 |
| 3 | Tabelas técnicas no painel (frontend) | 1 e 2 |

O bloco 2 depende de 1 porque, com lote, `valorEmEstoque` é a soma de
`quantidade × custoUnitario` por lote, não `saldo × custoMedio`.

**Fora de escopo, e conhecido:** os três Critical do backend documentados em
`docs/superpowers/2026-08-25-estoque-pendencias.md` (§1.1 `dist/` não
reconstruído, §2.1 rota de estorno sem autenticação, §2.2 `verifyJWT` que não
amarra o chamador ao tenant). O usuário optou por priorizar o recurso. **O deploy
do backend continua bloqueado pelo §1.1 enquanto isso.**

## 3. Modelo de dados

```prisma
enum TipoInsumo {
  MATERIA_PRIMA   // comprado e consumido: queijo, farinha, embalagem
  PRODUZIDO       // feito na casa, vira insumo de outro: massa, molho
  REVENDA         // comprado e vendido como está: refrigerante, cerveja
}

model Insumo {
  // ... campos atuais
  tipo   TipoInsumo @default(MATERIA_PRIMA)
  codigo String?
  lotes  StockLote[]

  @@unique([tenantId, codigo])
}

model StockLote {
  id                Int       @id @default(autoincrement())
  tenant            Tenant    @relation(fields: [tenantId], references: [id])
  tenantId          Int
  insumo            Insumo    @relation(fields: [insumoId], references: [id])
  insumoId          Int
  quantidadeInicial Decimal   @default(0) @db.Decimal(18, 6)
  quantidade        Decimal   @db.Decimal(18, 6)
  custoUnitario     Decimal   @db.Decimal(18, 6)
  validade          DateTime?
  semOrigem         Boolean   @default(false)
  created_at        DateTime  @default(now())
  updated_at        DateTime  @updatedAt

  movimentos        StockMovement[]

  @@index([insumoId, validade, id])
  @@index([tenantId])
}

model Stock {
  // quantidade permanece: agregado dos lotes, para leitura rápida
  // custoMedio REMOVIDO
}

model StockMovement {
  // ... campos atuais
  lote   StockLote? @relation(fields: [loteId], references: [id])
  loteId Int?

  @@unique([orderId, insumoId, tipo, loteId])
}
```

Back-relations obrigatórias: `Tenant` recebe `stockLotes StockLote[]`.

### 3.1 Justificativa dos campos não óbvios

**Um movimento por lote consumido.** Uma venda de 10.000 g atravessando três
lotes grava **três** linhas no razão, cada uma com seu `loteId`. Mantém o razão
plano: o saldo do lote é uma soma, o saldo do insumo é uma soma. A alternativa
(um movimento com tabela de rateio) preservaria "um lançamento por evento de
negócio" ao custo de transformar toda verificação numa junção.

**`quantidadeInicial`** existe porque `loteId` não pode ser backfilled — ver §5.

**`loteId` é nullable** por essa mesma razão: os movimentos da era pré-lote
permanecem com `NULL` para sempre, porque o trigger append-only recusa `UPDATE`.
Todo movimento criado após a migração tem `loteId` preenchido.

**`semOrigem`** marca o lote virtual que recebe saída sem cobertura (§4.3).

## 4. Consumo FEFO e concorrência

### 4.1 A colisão entre ordem de consumo e ordem de trava

FEFO exige consumir por validade crescente. Prevenção de deadlock exige travar
numa ordem consistente entre transações. **As duas ordens não coincidem**: se
duas transações travarem lotes por validade, e a validade divergir do id, elas se
cruzam — A segura o lote 7 e quer o 3, B segura o 3 e quer o 7.

**Solução: travar tudo primeiro, consumir depois.**

```ts
// Nível externo: insumos em ordem crescente de insumoId — inalterado.
for (const mov of movimentosOrdenadosPorInsumoId) {

  // 1. Garante o lote virtual atomicamente, se for saída.
  //    INSERT ... ON CONFLICT DO NOTHING sobre o índice parcial (§4.3).

  // 2. Trava TODOS os lotes deste insumo, em ordem de ID.
  const lotes = await tx.$queryRaw<LoteTravado[]>`
    SELECT id, quantidade, "custoUnitario", validade, "semOrigem"
    FROM "StockLote"
    WHERE "insumoId" = ${mov.insumoId}
    ORDER BY id
    FOR UPDATE
  `;

  // 3. Reordena em memória para FEFO. Nenhuma trava nova é adquirida.
  const fefo = ordenarFefo(lotes);

  // 4. Escreve: um StockMovement por lote tocado, update em cada lote,
  //    e o agregado em Stock.
}
```

Travar todos os lotes do insumo é mais grosseiro que travar só os necessários,
mas é a única forma de ter as duas propriedades. O custo é baixo: são os lotes de
**um** insumo, não da tabela.

### 4.2 Ordem FEFO

`validade ASC NULLS LAST, id ASC`.

Lote sem validade não vence, então não deve ser consumido antes de um que está
vencendo. Entre lotes de mesma validade, o mais antigo primeiro.

**Lote com `quantidade <= 0` é ignorado no consumo** — inclusive o virtual, que é
negativo. Só entra na conta como destino de última instância (§4.3).

### 4.3 Lote virtual: saída sem cobertura

Venda nunca é bloqueada por falta — decisão mantida da spec anterior. Quando
nenhum lote tem saldo, a saída vai para o **lote sem origem**: um por insumo,
`validade = NULL`, `custoUnitario = 0`, `semOrigem = true`.

Só pode existir um por insumo, e ele é criado sob concorrência. Prisma não modela
índice parcial, então entra como SQL cru na migration, ao lado do trigger:

```sql
CREATE UNIQUE INDEX stock_lote_sem_origem_unico
  ON "StockLote" ("insumoId") WHERE "semOrigem" = true;
```

**O lote virtual não é abatido por compras futuras.** Ele permanece negativo, e o
insumo passa a ter, por exemplo, `-400` no virtual mais `+1000` no lote novo —
saldo 600, correto, com o negativo ainda visível no detalhe. Fazer a compra
seguinte quitar o virtual esconderia que houve venda sem cobertura, que é
exatamente o que o alerta existe para mostrar.

**O lote virtual pode ficar positivo, e isso é intencional.** Ele não é "o balde
do negativo" — é o balde do **sem procedência**. Além da saída sem cobertura, ele
recebe o ajuste de inventário positivo (§4.4), que cria estoque sem lote de
origem nem validade conhecida. Logo seu saldo pode ser negativo, zero ou
positivo.

Quando positivo, ele participa do consumo FEFO normalmente — e por ter
`validade = NULL` é consumido **por último**, o que é a ordem correta: estoque de
procedência desconhecida deve sair depois do que tem validade rastreada.

**Custo indefinido, e isso é uma limitação conhecida.** O consumo pelo lote
virtual entra com custo 0. Isso subestima o CMV do período — o mesmo furo de
valorização já documentado em `2026-08-25-estoque-pendencias.md` §3.1, agora com
outra causa. Registrar; não resolver nesta spec.

### 4.4 Cada tipo de movimento

| Movimento | Comportamento |
|---|---|
| `ENTRADA_COMPRA` | **Cria** um lote novo. Nenhuma fusão com lotes existentes: duas compras do mesmo insumo no mesmo dia são dois lotes, porque podem ter validades diferentes. Aceita `validade` opcional. |
| `SAIDA_VENDA` | Consome FEFO. Um movimento por lote tocado. |
| `PERDA` | Consome FEFO — o que estraga é o mais velho. |
| `AJUSTE_INVENTARIO` negativo | Consome FEFO. |
| `AJUSTE_INVENTARIO` positivo | Vai para o lote virtual: não tem lote de origem nem validade conhecida. A tela deve dizer isso. |
| `PRODUCAO_CONSUMO` | Consome FEFO dos insumos da ficha. |
| `PRODUCAO_ENTRADA` | Cria lote do insumo produzido, `validade` opcional. |
| `ESTORNO_CANCELAMENTO` | Devolve **aos lotes originais** — ver §4.5. |

### 4.5 Estorno

Funciona por construção: os movimentos `SAIDA_VENDA` carregam `loteId` e
`custoUnitario`, então `estornarPedido` cria um `ESTORNO_CANCELAMENTO` por linha,
com o mesmo lote e o mesmo custo. É a forma que já existe, com um campo a mais
copiado.

**Idempotência:** `@@unique([orderId, insumoId, tipo, loteId])` substitui a
constraint antiga. Um segundo estorno tentaria inserir o mesmo conjunto de
`(orderId, insumoId, tipo, loteId)` e colide na primeira linha, dentro da
transação — mesma garantia de antes, agora por lote.

Movimentos da era pré-lote têm `loteId = NULL`; Postgres trata `NULL` como
distinto em índice único, então não colidem entre si nem com os novos.

## 5. As três invariantes

`StockMovement.loteId` **não pode ser backfilled** — o trigger append-only recusa
`UPDATE`. Os movimentos que já existem nunca apontarão para lote. Se a migração
criar um lote inicial com o saldo atual, uma invariante ingênua "quantidade do
lote == soma dos seus movimentos" falharia: o lote tem 15.000 e nenhum movimento
aponta para ele.

`quantidadeInicial` resolve isso, e a invariante fica **uniforme, sem exceção**:

| # | Invariante |
|---|---|
| 1 | `lote.quantidade == lote.quantidadeInicial + SUM(movimentos onde loteId = lote.id)` |
| 2 | `Stock.quantidade == SUM(lote.quantidade do insumo)` |
| 3 | `Stock.quantidade == SUM(todos os movimentos do insumo)` |

Para um lote criado por compra, `quantidadeInicial = 0` e o movimento de entrada
fornece o `+20000`. Para o lote migrado, `quantidadeInicial = 15000` e nenhum
movimento; conforme ele é consumido, os movimentos negativos entram na mesma
soma.

A invariante 3 é a antiga e **continua valendo**, porque `SUM(quantidadeInicial)`
de um insumo é exatamente a soma dos seus movimentos pré-migração. É o elo que
costura as duas eras sem reescrever histórico.

Todas as três são somas puras — nenhuma precisa de `CASE WHEN`.

**A invariante 3 parece redundante e não é — não a remova.** Matematicamente ela
decorre de 1 e 2 *desde que* `SUM(quantidadeInicial)` seja igual à soma dos
movimentos com `loteId = NULL`. Essa igualdade é o elo entre as duas eras, e
**nada mais no sistema a verifica**. A invariante 3 é o teste desse elo: se a
migração calculou um `quantidadeInicial` errado, 1 e 2 continuam fechando e só a
3 acusa.

### 5.1 Correção da cegueira da reconciliação

A query atual parte de `FROM "Stock"`, então apagar a linha de `Stock` esconde a
divergência e reporta "íntegro" — falha documentada em
`2026-08-25-estoque-pendencias.md` §3.2.

Como a query está sendo reescrita de qualquer forma, ela nasce com **`FULL OUTER
JOIN`** nos três níveis, detectando linha ausente em qualquer lado. Corrige uma
pendência conhecida no momento em que custa quase nada.

O endpoint devolve as divergências separadas por nível, para que a mensagem diga
onde está o problema em vez de só que existe.

## 6. Migração

```sql
-- 1. Um lote por insumo com saldo, carregando o custo médio vigente.
INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial","quantidade",
                         "custoUnitario","validade","semOrigem","created_at")
SELECT s."tenantId", s."insumoId", s.quantidade, s.quantidade,
       s."custoMedio", NULL, false, NOW()
FROM "Stock" s
WHERE s.quantidade <> 0;

-- 2. O custo médio deixa de existir.
ALTER TABLE "Stock" DROP COLUMN "custoMedio";
```

O custo médio vigente é a melhor aproximação disponível para o custo do lote
migrado, e é honesta: é literalmente o custo médio daquele estoque.

Insumo com saldo zero não gera lote — o primeiro movimento cria o que precisar.

**Nenhum movimento é tocado. O trigger permanece ativo durante a migração
inteira.**

### 6.1 Ordem das operações na migration

1. `CREATE TYPE "TipoInsumo"`.
2. `ALTER TABLE "Insumo"` — `tipo` com default, `codigo` nullable, índice único.
3. `CREATE TABLE "StockLote"` + índices + FKs.
4. Índice único parcial do lote virtual (SQL cru, §4.3).
5. `ALTER TABLE "StockMovement" ADD COLUMN "loteId"` nullable + FK.
6. Trocar a constraint única de `StockMovement` (drop a antiga, cria a nova).
7. O `INSERT` do lote inicial (§6).
8. `ALTER TABLE "Stock" DROP COLUMN "custoMedio"`.

O passo 7 vem **depois** do 3 e **antes** do 8: precisa da tabela criada e do
`custoMedio` ainda existindo.

## 7. Testes

O runner (Vitest) e o banco de teste isolado (`foxdelivery_test`) já existem.

1. **`ordenarFefo` puro** — tabela de casos: validades distintas, validade nula
   misturada com datas, empate de validade decidido por id, lote de saldo zero
   ou negativo ignorado.
2. **Consumo que atravessa lotes** — 3 lotes, saída maior que o primeiro:
   assertar um movimento por lote tocado, com o `custoUnitario` de cada lote, e
   os saldos resultantes.
3. **Saída sem cobertura** — nenhum lote com saldo: assertar que a venda passa,
   que o lote virtual foi criado uma única vez, e que o saldo do insumo ficou
   negativo.
4. **Compra depois do virtual** — assertar que o virtual **permanece** negativo e
   não é abatido.
5. **Estorno devolve aos lotes originais** — venda atravessando 2 lotes,
   cancelamento: assertar `ESTORNO_CANCELAMENTO` por lote, com o custo de cada
   lote original.
6. **Idempotência do estorno** — segundo estorno viola
   `@@unique([orderId, insumoId, tipo, loteId])`. Assertar `P2002`, não um
   `.rejects.toThrow()` pelado.
7. **Concorrência** — duas transações concorrentes consumindo o mesmo insumo
   multi-lote via `Promise.all`. Assertar saldo final correto e ausência de
   deadlock. Deve falhar se a trava não cobrir todos os lotes.
8. **As três invariantes como teste de propriedade** — centenas de movimentos
   aleatórios de todos os tipos, PRNG determinístico com semente fixa, depois
   assertar as três invariantes de §5.
9. **Detecção** — corromper cada nível por fora (apagar linha de `Stock`, apagar
   lote, alterar `quantidade` de lote) e assertar que a reconciliação **acusa**
   em cada caso, com valores exatos. Um detector que nunca acusa passa em
   qualquer suíte.
10. **Migração** — aplicar sobre um banco com saldo e movimentos pré-existentes;
    assertar que as três invariantes fecham depois, e que nenhum movimento foi
    alterado.

Ao asserir que algo falha, asserir **como** falha. Esse padrão custou quatro
correções no build anterior.

## 8. Riscos

| Risco | Mitigação |
|---|---|
| Deadlock entre transações multi-lote | Travar todos os lotes do insumo em ordem de id, consumir FEFO em memória (§4.1); teste 7 cobre |
| Custo do lote virtual é 0, subestima CMV | Limitação declarada (§4.3); mesma classe do §3.1 das pendências |
| Migração sobre razão imutável | `quantidadeInicial` em vez de backfill; nenhum `UPDATE` em `StockMovement` |
| Contenção maior sob pico no mesmo insumo | Trava por insumo, não por tabela; timeout explícito de 15 s como nos demais chamadores |
| `custoMedio` removido mas ainda lido em algum lugar | `npx tsc --noEmit` pega; a remoção de `custoMedio.ts` força os call sites a aparecer |
