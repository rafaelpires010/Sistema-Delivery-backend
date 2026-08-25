# Estoque por Insumo e Ficha Técnica

**Data:** 2026-08-25
**Repo:** `Sistema-Delivery-backend` (foxdelivery-backend)
**Status:** design aprovado, aguardando plano de implementação

## 1. Objetivo

Controle de estoque multi-tenant no nível de **insumo**, onde a venda de um
produto consome insumos segundo uma **ficha técnica**. O requisito central é
que **todo movimento seja computado**: nenhum consumo, entrada, perda ou
estorno pode se perder, e a integridade do saldo deve ser verificável a
qualquer momento — não presumida.

A garantia é estrutural, não disciplinar. O sistema é construído de modo que
violá-la exija derrubar uma constraint ou um trigger do banco.

## 2. Decisões

| Decisão | Escolha | Consequência |
|---|---|---|
| Granularidade | Insumo + ficha técnica | Produto não tem saldo próprio; saldo vive no insumo |
| Falta de insumo | Permite vender, saldo vai a negativo + alerta | Sem trava de concorrência, sem reserva |
| Momento da baixa | Criação do pedido, na mesma transação | Cancelamento gera estorno explícito |
| Movimentos | Venda, estorno, compra, perda, ajuste, produção | Sete tipos, conjunto fechado |
| Locais | Saldo único por tenant | Sem depósito, sem transferência |
| Custo | Saldo agregado + custo médio ponderado | Sem lote, sem FIFO, sem validade por lote |
| Unidades | Unidade base por insumo + fator na entrada | Saldo e razão sempre na unidade base |
| Manutenção do saldo | Razão imutável + saldo materializado | Invariante `SUM(razão) == saldo` |

### 2.1 Não são casos especiais

- **Revenda** (Coca 2L): insumo de unidade `un` com ficha de `1 un`. Um motor só.
- **Adicionais**: `Complement.productId` aponta para um `Product`, que tem ficha.
  Consomem estoque sem regra nova.

### 2.2 A baixa de venda para no insumo

A ficha de um produto lista insumos. Vender pizza consome `250 g de massa`;
**não** desce até farinha e água. A ficha de um insumo produzido (massa) é
usada apenas pelo evento de `PRODUCAO`, que é explícito e separado.

Consequência: **o caminho de venda não tem recursão**. Explosão de um nível.
Detecção de ciclo é necessária apenas no **cadastro** da ficha, para impedir
que um insumo produzido dependa de si mesmo direta ou indiretamente.

## 3. Modelo de dados

Convenção: `tenantId` (padrão dos modelos recentes: `Venda`, `Campanhas`), não
`id_tenant` (padrão antigo).

Todos os campos numéricos do subsistema são **`Decimal`**, nunca `Float`. Ver
§6.1 para o motivo — a invariante é inverificável com ponto flutuante.

```prisma
enum TipoMovimento {
  ENTRADA_COMPRA
  SAIDA_VENDA
  ESTORNO_CANCELAMENTO
  PERDA
  AJUSTE_INVENTARIO
  PRODUCAO_CONSUMO
  PRODUCAO_ENTRADA
}

model Insumo {
  id            Int      @id @default(autoincrement())
  tenant        Tenant   @relation(fields: [tenantId], references: [id])
  tenantId      Int
  nome          String
  unidadeBase   String   // "g" | "ml" | "un" — imutável após criação
  estoqueMinimo Decimal  @default(0) @db.Decimal(18, 6)
  ativo         Boolean  @default(true)
  created_at    DateTime @default(now())
  updated_at    DateTime @updatedAt

  saldo         Stock?
  movimentos    StockMovement[]
  usadoEmFichas FichaTecnicaItem[]
  fichaPropria  FichaTecnica?      @relation("FichaDoInsumo")

  @@unique([tenantId, nome])
  @@index([tenantId])
}

model FichaTecnica {
  id         Int      @id @default(autoincrement())
  tenant     Tenant   @relation(fields: [tenantId], references: [id])
  tenantId   Int
  product    Product? @relation(fields: [productId], references: [id])
  productId  Int?     @unique
  insumo     Insumo?  @relation("FichaDoInsumo", fields: [insumoId], references: [id])
  insumoId   Int?     @unique
  rendimento Decimal  @default(1) @db.Decimal(18, 6)
  itens      FichaTecnicaItem[]
  created_at DateTime @default(now())
  updated_at DateTime @updatedAt

  @@index([tenantId])
}

model FichaTecnicaItem {
  id         Int          @id @default(autoincrement())
  ficha      FichaTecnica @relation(fields: [fichaId], references: [id], onDelete: Cascade)
  fichaId    Int
  insumo     Insumo       @relation(fields: [insumoId], references: [id])
  insumoId   Int
  quantidade Decimal      @db.Decimal(18, 6)

  @@unique([fichaId, insumoId])
}

model Stock {
  id         Int      @id @default(autoincrement())
  tenant     Tenant   @relation(fields: [tenantId], references: [id])
  tenantId   Int
  insumo     Insumo   @relation(fields: [insumoId], references: [id])
  insumoId   Int      @unique
  quantidade Decimal  @default(0) @db.Decimal(18, 6)
  custoMedio Decimal  @default(0) @db.Decimal(18, 6)
  updated_at DateTime @updatedAt

  @@index([tenantId])
}

model StockMovement {
  id            Int           @id @default(autoincrement())
  tenant        Tenant        @relation(fields: [tenantId], references: [id])
  tenantId      Int
  insumo        Insumo        @relation(fields: [insumoId], references: [id])
  insumoId      Int
  tipo          TipoMovimento
  quantidade    Decimal       @db.Decimal(18, 6)  // COM SINAL: negativo = saída
  custoUnitario Decimal       @db.Decimal(18, 6)
  saldoApos     Decimal       @db.Decimal(18, 6)
  order         Order?        @relation(fields: [orderId], references: [id])
  orderId       Int?
  motivo        String?       // obrigatório em PERDA e AJUSTE_INVENTARIO
  userTenantId  Int?
  created_at    DateTime      @default(now())

  @@unique([orderId, insumoId, tipo])   // idempotência — ver §5.3
  @@index([tenantId, insumoId, created_at])
}
```

### 3.1 Justificativa dos campos não óbvios

**`quantidade` com sinal.** Saída grava `-400`, não `400` com flag de direção.
Faz a invariante ser um `SUM()` puro, sem `CASE WHEN tipo IN (...)`. Se somar
todas as linhas não der o saldo, o modelo está errado.

**`saldoApos`.** Redundante de propósito. Permite auditar o extrato linha a
linha sem re-somar o histórico, e serve como segundo detector de divergência.

**`enum TipoMovimento`.** O schema atual não usa enums (`Order.status`,
`Venda.status` são `String` com comentário). Desvio deliberado: o conjunto é
fechado e o banco deve recusar um oitavo valor.

### 3.2 Semântica de `rendimento`

`rendimento` só tem significado em ficha de **insumo produzido**: uma receita de
massa que consome 3 kg de farinha e rende 5.000 g de massa tem
`rendimento = 5000`. O evento de `PRODUCAO` usa esse número para saber quanto
gerar de `PRODUCAO_ENTRADA` por execução da receita.

Em ficha de **produto**, `rendimento` deve ser sempre `1` e é ignorado pela
explosão. A ficha de um produto descreve o consumo de **uma** unidade vendida.
Permitir `rendimento = 2` ali ("receita que faz duas pizzas") criaria consumo
fracionário na venda e ambiguidade sobre arredondamento. Validar na escrita da
ficha: `productId != null` implica `rendimento == 1`.

### 3.3 Back-relations obrigatórias em modelos existentes

Prisma exige o campo inverso. As quatro tabelas novas referenciam `Tenant`,
então `Tenant` recebe:

```prisma
insumos        Insumo[]
fichasTecnicas FichaTecnica[]
stocks         Stock[]
stockMovements StockMovement[]
```

E ainda:

```prisma
// model Product
fichaTecnica   FichaTecnica?

// model Order
stockMovements StockMovement[]
```

Sem esses campos `prisma validate` falha. São adições puras — nenhuma coluna
nova nas tabelas existentes, nenhum dado migrado.

### 3.4 Deixado de fora deliberadamente

Header de Compra com nota fiscal; fornecedor como entidade; local/depósito e
transferência; lote, validade e FIFO; reserva de estoque.

## 4. Motor de baixa

Duas peças com fronteira nítida:

```ts
// PURA — aritmética, zero banco, 100% testável em unidade
explodirFicha(
  itens: { productId: number; quantidade: number }[],
  fichas: Map<number, FichaTecnica>
): Map<number, Decimal>   // insumoId -> quantidade total

// TRANSACIONAL — recebe o mapa pronto e escreve
aplicarMovimentos(
  tx: Prisma.TransactionClient,
  movimentos: { insumoId: number; quantidade: Decimal; tipo: TipoMovimento }[],
  origem: { orderId?: number; userTenantId?: number; motivo?: string }
): Promise<void>
```

A explosão ser pura é o que torna o núcleo testável sem fixture de banco.

### 4.1 Regras de `aplicarMovimentos`

**Agrega antes de escrever.** Pizza usa 200 g de queijo, adicional "queijo
extra" usa 50 g: um único movimento de `-250`, não dois. Dois writes no mesmo
insumo na mesma transação obrigariam o segundo a enxergar o resultado do
primeiro para calcular `saldoApos`.

**Custo médio só muda na entrada.** Saída consome ao custo médio vigente e não
o altera. Entrada recalcula:

```
novoMedio = (saldo × médio + qtdEntrada × custoEntrada) / (saldo + qtdEntrada)
```

**Guarda de saldo não-positivo.** Se `saldo <= 0`, o novo custo médio é o custo
da entrada, sem ponderação. A fórmula acima produz resultado sem sentido com
saldo negativo — e saldo negativo é estado esperado neste desenho (§2). Sem
essa guarda um único negativo envenena o CMV de todos os relatórios seguintes.

**Estorno usa o custo da linha original.** Copia `custoUnitario` dos movimentos
`SAIDA_VENDA` do pedido, não o custo médio atual. Cancelar venda após uma
compra que mexeu no médio não pode inventar lucro.

**Ordem determinística.** Movimentos escritos em ordem crescente de `insumoId`.
Dois pedidos simultâneos compartilhando insumos, travando em ordens diferentes,
é deadlock clássico do Postgres.

## 5. Integração com o pedido

### 5.1 Estado atual

`createOrder` (`src/controllers/orderController.ts`) faz três escritas soltas,
sem transação: `order.create` (~465), `order.update` só para gravar
`guestToken` (~508), `cupons.update` (~551), depois emite socket.

### 5.2 Desenho alvo

A segunda escrita é eliminável: `guestToken` é `randomBytes(8)` e não depende
do retorno do `create`. Gerando antes, entra no próprio `create` — o `update`
desaparece junto com o bloco `include` de ~40 linhas duplicado verbatim.

```ts
// 1. LEITURAS — fora da transação, que precisa ser curta
const fichas  = await carregarFichas(tenantId, productIds);
const consumo = explodirFicha(itens, fichas);          // pura

// 2. ESCRITAS — tudo ou nada
const order = await prisma.$transaction(async (tx) => {
  const created = await tx.order.create({ data: { ...dados, guestToken } });
  if (cupomToUpdate) await tx.cupons.update({ /* ... */ });
  await aplicarMovimentos(tx, consumo, { orderId: created.id });
  return created;
});

// 3. EFEITO EXTERNO — só depois do commit
io.to(`tenant-${tenantId}`).emit('novo-pedido', order);
```

**Leitura fora, escrita dentro.** A transação do Prisma expira em 5 s por
padrão; carregar fichas lá dentro seguraria a transação durante I/O que não
precisa de atomicidade.

**Socket depois do commit.** Emitir dentro da transação faz um rollback deixar
pedido fantasma na tela da cozinha — impresso sai, pedido não existe.

### 5.3 Cancelamento e idempotência

Em `updateOrderStatus`, quando o status novo é `cancelled` e o anterior não
era, grava `ESTORNO_CANCELAMENTO` copiando `custoUnitario` das linhas
`SAIDA_VENDA` daquele pedido, na mesma transação da mudança de status.

A proteção contra estorno duplo **não** é `if (jáEstornou) return` — isso é
corrida entre o check e o write. É a constraint:

```prisma
@@unique([orderId, insumoId, tipo])
```

O segundo estorno viola e morre no banco. Postgres trata `NULL` como distinto
em índice único, então movimentos sem pedido (compra, perda, ajuste) não são
afetados.

### 5.4 Escopo do toque em código existente

Alterar apenas `createOrder` e `updateOrderStatus`. Remover o
`prisma.$disconnect()` do `finally` **dessas duas funções** — num servidor de
vida longa isso derruba o pool compartilhado e pode abortar transação alheia.

Existem 35 ocorrências de `$disconnect()` em 9 controllers. As demais **não**
fazem parte deste trabalho.

## 6. A invariante e a reconciliação

### 6.1 Por que `Decimal` e não `Float`

Com `Float`, `SUM(movimentos) == Stock.quantidade` é inverificável. Aritmética
binária de ponto flutuante não é associativa: somar dezenas de milhares de
movimentos produz resultado diferente do saldo incrementado um a um, sem que
exista bug. Seria necessário comparar com tolerância — e uma divergência real
menor que a tolerância passaria despercebida. A invariante deixaria de
garantir. `Decimal` mapeia para `numeric` do Postgres, é exato, e a comparação
é `=` sem margem.

`Order.preco` e demais campos `Float` existentes permanecem como estão.
Conversão acontece na fronteira do subsistema.

### 6.2 Camada 1 — razão imutável no banco

Prisma não modela trigger; entra como migration SQL crua:

```sql
CREATE FUNCTION stock_movement_imutavel() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'StockMovement é append-only: % bloqueado', TG_OP;
END; $$ LANGUAGE plpgsql;

CREATE TRIGGER stock_movement_append_only
  BEFORE UPDATE OR DELETE ON "StockMovement"
  FOR EACH ROW EXECUTE FUNCTION stock_movement_imutavel();
```

Isto separa "prometemos não alterar" de "não é possível alterar". Código futuro
com bug, migration descuidada, edição manual no Prisma Studio — tudo esbarra no
banco. É a peça que sustenta o resto: se o razão pode ser reescrito, nenhuma
reconciliação significa nada.

### 6.3 Camada 2 — a invariante

```sql
SELECT s."insumoId",
       s.quantidade                   AS saldo,
       COALESCE(SUM(m.quantidade), 0) AS razao
FROM "Stock" s
LEFT JOIN "StockMovement" m ON m."insumoId" = s."insumoId"
GROUP BY s."insumoId", s.quantidade
HAVING s.quantidade <> COALESCE(SUM(m.quantidade), 0);
```

Zero linhas = estoque íntegro. Qualquer linha = bug, com o insumo apontado.
Exposta como endpoint e executada como job periódico.

### 6.4 Camada 3 — divergência alerta, nunca conserta

Auto-corrigir o saldo para o valor do razão apaga a evidência do bug e faz o
sistema voltar a parecer certo enquanto continua errando. O job **reporta**.

Se o gestor decidir aceitar, o acerto entra como `AJUSTE_INVENTARIO` com
motivo. Até a correção do estoque é uma linha do razão. Nada é reescrito.

### 6.5 Alertas

- Saldo negativo (estado esperado neste desenho, mas sempre visível).
- Saldo abaixo de `Insumo.estoqueMinimo`.

## 7. API

Sob `/admin/:tenantSlug/...` com `verifyJWT`, seguindo `routes/painel-delivery/admin.ts`.

```
GET    /admin/:tenantSlug/insumos                 lista + saldo + custo médio
POST   /admin/:tenantSlug/insumos                 cadastra
PUT    /admin/:tenantSlug/insumos/:id             nome, mínimo, ativo
GET    /admin/:tenantSlug/products/:id/ficha      ficha do produto
PUT    /admin/:tenantSlug/products/:id/ficha      grava ficha (valida ciclo)

POST   /admin/:tenantSlug/estoque/entrada         compra: qtd × fator + custo
POST   /admin/:tenantSlug/estoque/perda           exige motivo
POST   /admin/:tenantSlug/estoque/ajuste          contagem física → grava diferença
POST   /admin/:tenantSlug/estoque/producao        consome ficha, gera insumo

GET    /admin/:tenantSlug/estoque/movimentos      extrato, filtro insumo/período
GET    /admin/:tenantSlug/estoque/alertas         negativos + abaixo do mínimo
GET    /admin/:tenantSlug/estoque/reconciliacao   a invariante como health check
```

**Ausências deliberadas.** Não há `DELETE` nem `PUT` de movimento: erro de
lançamento se corrige com contra-movimento. E `unidadeBase` não é editável após
a criação — trocar `kg` por `g` reinterpretaria todo o histórico de uma vez.

## 8. Testes

O projeto **não tem nenhum teste nem test runner** (`package.json` sem script
`test`, nenhum `.test.ts` no repo). Montar o runner faz parte deste trabalho.
Proposta: **Vitest** — nativo em TS, sem a config de Babel que o Jest exigiria.

1. **`explodirFicha` puro** — tabela de casos. "2 pizzas + 1 queijo extra =
   450 g de queijo". Sem banco.
2. **Custo médio** — incluindo saldo negativo recebendo compra (§4.1).
3. **Integração contra o Postgres do docker-compose** — três coisas que só o
   banco real prova: transação abortada não deixa movimento órfão; segundo
   estorno morre na constraint; `UPDATE`/`DELETE` em `StockMovement` morrem no
   trigger.
4. **Invariante como teste de propriedade** — gera centenas de movimentos
   aleatórios de todos os tipos, depois afirma `SUM(movimentos) ==
   Stock.quantidade` para todo insumo. Verifica literalmente a promessa do
   sistema.

Implementação segue TDD: teste antes do código de produção.

## 9. Fora de escopo

- UI do painel purple (este design é backend).
- As outras 30 chamadas de `$disconnect()` (§5.4).
- **Bug de segurança pré-existente, não relacionado:** em
  `routes/painel-delivery/admin.ts` linhas 134, 137, 140 e 143, `verifyJWT` está
  posicionado **depois** do controller
  (`router.put("/:tenantSlug/infos/:tenantId", updateTenantInfos, verifyJWT)`).
  Express executa em ordem: o controller responde e o middleware de auth nunca
  barra. Essas quatro rotas de edição de tenant estão abertas. Registrado aqui
  para não se perder; corrigir em trabalho separado.

## 10. Riscos

| Risco | Mitigação |
|---|---|
| Produto sem ficha cadastrada vende sem baixar nada | Endpoint de alerta lista produtos ativos sem ficha |
| Cadastro errado de ficha distorce o estoque em escala | `AJUSTE_INVENTARIO` corrige; razão preserva o histórico |
| Transação maior aumenta contenção no `createOrder` | Leituras fora da transação; ordem determinística de escrita |
| `Decimal` do Prisma exige cuidado em JS | Nunca converter para `number` em cálculo; usar a lib decimal do Prisma |
