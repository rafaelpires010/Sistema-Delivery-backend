# Estoque — Pendências pós-review

**Data:** 2026-08-25
**Branch:** `feat/estoque-ficha-tecnica` (19 commits, nunca publicada)
**Origem:** review final de branch inteira, após as 11 tasks do plano
**Status do branch:** funcional e testado (88/88 testes, `tsc --noEmit` limpo), **não mergeado**

## Como usar este documento

Cada item tem: onde está, o que acontece, como reproduzir quando aplicável, e a
correção sugerida. Os itens marcados **[PRÉ-EXISTENTE]** já existiam antes deste
trabalho — mas em vários casos o estoque os tornou mais graves, porque o razão é
append-only e o dano deixa de ser corrigível.

Ordem sugerida de ataque: Bloqueadores → Segurança → Corretude → Qualidade.

---

## O que está sólido (não mexer sem motivo)

Verificado no review final, com sondas empíricas contra o banco de teste:

- **A invariante de quantidade `SUM(razão) == saldo` não é quebrável pela API.**
  `aplicarMovimentos` é o único escritor de `Stock` em toda a branch.
- **Ordem de trava consistente em todos os caminhos.** `aplicarMovimentos` ordena
  por `insumoId` crescente; `custoDaProducao` pré-trava o conjunto completo
  deduplicado na mesma ordem. Nenhum caminho adquire na ordem inversa.
- **A aritmética `numeric(18,6)` não abre folga.** `Stock.quantidade` é sempre
  múltiplo exato de `1e-6`, então `SUM(round(qᵢ))` bate com o saldo acumulado por
  indução. Entradas de precisão maior são seguras.
- **O trigger append-only funciona**, inclusive contra o dono do banco no `psql`.
- **O teste de concorrência é discriminador real**: o código sem trava corrompeu o
  saldo em 19 de 20 execuções; o código atual acertou 6 de 6.
- **O teste de propriedade tem dentes**: falha contra uma `reconciliar()` que
  devolva vazio, porque afirma valores exatos.

---

## 1. Bloqueadores de deploy

### 1.1 O artefato publicado não contém a feature

**Onde:** `vercel.json`, `package.json` (script `vercel-build`), diretório `dist/`

`vercel.json` serve `./dist/server.js`. O `vercel-build` roda apenas
`prisma migrate deploy && prisma generate` — **não roda `tsc`**. A branch não
alterou nenhum arquivo sob `dist/`.

Evidência:
- `git diff 0a90a6a..95fdf35 -- dist` → vazio
- `dist/controllers/orderController.js` → 0 ocorrências de `aplicarMovimentos`
- `dist/services/estoque/` → não existe
- `dist/routes/painel-delivery/admin.js` → 0 ocorrências de `insumos`

**Consequência:** merge + deploy cria as tabelas e o trigger append-only em
produção enquanto serve o código antigo. Nenhuma rota de estoque, nenhum movimento
na venda. A feature fica no ar e morta, com aparência de pronta.

**Correção — duas opções, escolher uma:**

| Opção | Prós | Contras |
|---|---|---|
| Mover `tsc` para o `vercel-build` | Para de versionar artefato; build sempre coerente com o fonte | Muda como o deploy funciona hoje |
| Rodar `npm run build` e commitar `dist/` | Mantém o fluxo atual | Continua versionando artefato; gera ruído de normalização CRLF em ~26 arquivos não relacionados |

**Nota de contexto:** durante a execução do plano, os implementadores foram
instruídos a **não** rodar `npm run build` justamente para não sujar o working tree
com o ruído de CRLF. Foi a decisão certa para cada task isolada e errada para a
branch como um todo.

---

## 2. Segurança

### 2.1 Rota de estorno sem autenticação nenhuma **[PRÉ-EXISTENTE, agravado]**

**Onde:** `src/routes/orderRouter.ts:28`

```ts
router.put("/:tenantSlug/orders/:orderId/status", updateOrderStatus);
```

Sem `verifyJWT`, e o router é montado em `/` (`server.ts:36-48`).

**Antes desta branch:** um anônimo podia alterar um campo de texto de status —
errado, mas corrigível.

**Depois desta branch:** o mesmo anônimo pode iterar ids sequenciais chamando
`PUT {"status":"cancelled"}` e gravar `ESTORNO_CANCELAMENTO` em qualquer tenant.
Como o razão é append-only, esses lançamentos **não podem ser removidos** — apenas
compensados por contra-movimento. O saldo fica inflado permanentemente.

**Correção:** acrescentar `verifyJWT` à rota. Uma linha.

### 2.2 `verifyJWT` não amarra o chamador ao tenant da URL **[PRÉ-EXISTENTE]**

**Onde:** `src/middlewares/jwt.ts:14-35`, e as 13 rotas novas em
`src/routes/painel-delivery/admin.ts:344-366`

O middleware valida o token e carrega o usuário, mas **nunca verifica que ele
pertence ao `:tenantSlug` da rota**. Cada controller escopa suas queries pelo slug
— ou seja, pelo slug que o atacante escolher.

Qualquer JWT válido de qualquer tenant pode ler o estoque de outro e gravar linhas
**permanentes e indeléveis** no razão alheio, via `/estoque/entrada|perda|ajuste|producao`
e os dois `PUT` de ficha.

**A correção já existe neste repo.** `src/controllers/vendasController.ts:284-295`
faz exatamente a checagem certa:

```ts
userTenant.findFirst({ where: { userId, tenant: { slug } } })  // → 403 se não achar
```

**Correção:** extrair isso num middleware compartilhado e aplicar às 13 rotas
novas. Bônus: o `userTenant.id` resultante resolve de graça o item 4.4 abaixo.

**Nota:** as rotas pré-existentes têm o mesmo problema, mas ali o dano é reversível.
Nas seis rotas de escrita de estoque, não é.

### 2.3 Quatro rotas de edição de tenant não autenticam **[PRÉ-EXISTENTE, intocado]**

**Onde:** `src/routes/painel-delivery/admin.ts` linhas 155, 158, 161, 164

```ts
router.put("/:tenantSlug/infos/:tenantId", updateTenantInfos, verifyJWT);
//                                          ^^^ controller antes do middleware
```

Express executa na ordem: o controller responde e o `verifyJWT` nunca chega a
barrar. As quatro rotas de edição de tenant estão abertas.

Deliberadamente não corrigido durante o plano (fora de escopo). As rotas novas
**não** copiaram o padrão — todas as 13 têm `verifyJWT` antes do controller.

---

## 3. Corretude

### 3.1 Custo médio pode ficar preso em zero, para sempre

**Onde:** `src/controllers/movimentoController.ts:225`

`registrarAjuste` passa `custoUnitario: custoMedioAtual`, que é `0` para um insumo
que ainda não tem linha em `Stock`. O endpoint não aceita campo de custo, então não
há como fazer melhor.

Reproduzido no review final contra `foxdelivery_test`:

```
apos ajuste +1000 (contagem física):  custoMedio = 0
apos compra real de 100 @ R$5,00:     custoMedio = 0,454545   (esperado: 5)
reconciliação detecta?                 []
```

O razão é append-only, então **não é desfazível pela API**. Todo relatório de CMV e
margem subsequente sai errado.

Isso atravessa a guarda que existe em `aplicarMovimentos.ts:94`, porque ela só
dispara em `custoUnitario === undefined` — e aqui um zero é fornecido
explicitamente.

**Correção — escolher uma:**
- Dar um campo de custo ao `POST /estoque/ajuste` (ajuste positivo é entrada de
  mercadoria e deveria ser valorado);
- Ou rejeitar valoração zero numa entrada, exigindo opt-in explícito do chamador.

### 3.2 A reconciliação é cega a linha de `Stock` removida

**Onde:** `src/services/estoque/reconciliacao.ts:39-44`

A query parte de `FROM "Stock" s LEFT JOIN "StockMovement" m`. `Stock`
deliberadamente não tem trigger.

Reproduzido: apagando uma linha de `Stock` que tinha 1000 unidades de razão atrás
dela, a `reconciliar()` devolve `[]` — "estoque íntegro". A única corrupção que o
desenho admite como possível (escrever na tabela materializada desprotegida) é
detectada quando a linha é **editada**, e não quando é **removida**.

A spec §6.3 tem a mesma forma — a branch é fiel à spec; a spec é que está errada.

**Correção:** `FULL OUTER JOIN`, ou uma segunda query agrupando `StockMovement` e
fazendo anti-join contra `Stock`.

### 3.3 Cancelar → descancelar → cancelar trava o pedido

**Onde:** `src/controllers/orderController.ts:659,667-681` + `src/services/estoque/estornarPedido.ts:24`

```ts
const cancelando = status === "cancelled" && orderExists.status !== "cancelled";
```

Nada impede um status **sair** de `cancelled`. No segundo cancelamento, o
`estornarPedido` reencontra as mesmas linhas `SAIDA_VENDA` e tenta reinserir
`ESTORNO_CANCELAMENTO`, violando `@@unique([orderId, insumoId, tipo])` → P2002 → a
transação inteira faz rollback, **incluindo o `tx.order.update`**.

Resultado: 500 para o chamador, e o pedido **nunca mais pode ir para `cancelled`**.

**Correção:** capturar P2002 dentro da transação e tratar como "já estornado",
deixando a mudança de status prosseguir.

### 3.4 Descancelar nunca reconsome estoque

**Onde:** mesmas linhas

Criar (−500) → cancelar (+500) → voltar para `preparing` → entregar. A comida sai
pela porta e o estoque fica superestimado em 500, para sempre.

**O razão e o saldo concordam perfeitamente, então a reconciliação não vê nada.**
É o único caminho conhecido que corrompe a dimensão de quantidade sem violar a
invariante — porque a invariante garante consistência interna, não correspondência
com a realidade física.

**Correção — escolher uma:**
- Gravar uma nova `SAIDA_VENDA` ao reabrir (exige `tipo` novo, ou trocar `tipo` por
  um número de sequência na chave única);
- Ou restringir as transições de status, tornando `cancelled` terminal.

### 3.5 Estoque de adicional dirigido por input não validado do cliente

**Onde:** `src/controllers/orderController.ts:499` → `src/services/estoque/explodirFicha.ts:13`

O `createOrder` valida o **id do complemento** contra o banco
(`orderController.ts:378`) e tira o preço de `complement.product.preco`. Mas o
`consumoDoCarrinho(cart)` lê o corpo cru do request, e o `explodirFicha` usa
`c.product.id` — a alegação do cliente, que nunca é conferida contra o `Complement`
resolvido.

Um cliente pode pedir queijo extra declarando outro `product.id`, e o queijo não é
baixado. O filtro por `tenantId` do `carregarFichas` mantém isso dentro de um
tenant — é furo de acurácia, não vazamento.

**Correção:** montar o `consumoDoCarrinho` a partir dos complementos já resolvidos
do banco, não de `req.body.cart`.

### 3.6 `$disconnect()` no mesmo client das novas transações

**Onde:** `src/controllers/orderController.ts:189` e `:260`

O arquivo instancia seu **próprio** `PrismaClient` (`orderController.ts:16`),
separado do `lib/prisma`. O `getOrderById` e o `getAllOrdersByUserAndTenant` ainda
chamam `await prisma.$disconnect()` em `finally` — nessa mesma instância, sobre a
qual o `createOrder` e o `updateOrderStatus` agora abrem `$transaction`.

Um GET de detalhe de pedido concorrente pode arrancar o pool debaixo de uma
transação de venda em andamento. Faz rollback limpo (não quebra a invariante), mas
derruba uma venda real.

É exatamente o risco que a spec §5.4 nomeia, no mesmo arquivo e no mesmo client.
Durante o plano, esses dois foram classificados junto com os outros 34 do projeto
como fora de escopo — classificação errada para estes dois.

**Correção:** remover os dois blocos `finally`. Os outros 34 continuam fora de
escopo.

### 3.7 `ON DELETE SET NULL` deixa ficha órfã

**Onde:** `prisma/migrations/20260825183444_estoque_insumo_ficha_tecnica/migration.sql:107`
combinado com `src/routes/productRouter.ts:19`

`FichaTecnica_productId_fkey ... ON DELETE SET NULL` transforma qualquer exclusão de
produto numa ficha com **ambos** os ids nulos, mais itens órfãos. E o
`DELETE /:tenantSlug/products/:productId` é publicamente alcançável, sem auth.

A Task 9 fechou a invariante "exatamente um dono" em código, mas a migration a
reabre na camada do banco.

**Correção:** trocar para `ON DELETE CASCADE`. Migration de uma linha.

### 3.8 `userTenantId` nunca é preenchido

**Onde:** `src/services/estoque/aplicarMovimentos.ts:131`, e os seis call sites

O campo existe e é aceito, mas nenhum chamador o passa, e o `listarMovimentos` nem
o devolve. Um razão de auditoria append-only **sem ator** — sabe-se o que aconteceu,
não quem fez.

**Correção:** preencher a partir da checagem de tenant-membership do item 2.2, que
já resolve o `userTenant.id`.

### 3.9 `listarMovimentos` trunca em 500 silenciosamente

**Onde:** `src/controllers/movimentoController.ts:414`

`take: 500`, sem cursor, sem total, sem `hasMore`. Num sistema cuja premissa é
"todo movimento é computado", o único endpoint que **lê** o razão descarta linhas
sem avisar.

**Correção:** paginação por cursor, ou ao menos devolver o total e um indicador de
truncamento.

---

## 4. Qualidade e consistência

Nenhum destes bloqueia; estão listados para quem for encostar no código.

| # | Onde | O quê |
|---|---|---|
| 4.1 | `estoqueSaudeController.ts:41` | `if (!qtd) continue;` pula insumo sem linha de `Stock`, então um insumo nunca recebido com `estoqueMinimo=500` nunca alerta |
| 4.2 | `estoqueSaudeController.ts:32` | `ativo: true` esconde saldo negativo de insumo desativado; a spec §6.5 diz que negativo é sempre visível |
| 4.3 | vários | Id de path malformado deriva em três respostas: 400 (`fichaTecnicaController.ts:27`), 404 (`movimentoController.ts:60`), 500 (`insumoController.ts:128`) |
| 4.4 | vários | Decimal malformado: 400 em `movimentoController.ts:7`, 500 em `insumoController.ts:77,138` |
| 4.5 | vários | `parseDecimal` duplicado com assinaturas diferentes; `tenantPorSlug` duplicado 3× e inline 2× |
| 4.6 | `insumoController.ts` | `criar`/`atualizar` devolvem o modelo cru (vazando `tenantId`, `created_at`) enquanto `listar` devolve forma curada |
| 4.7 | `movimentoController.ts:236,238` | `registrarAjuste` devolve 200 ou 201 do mesmo endpoint dependendo do dado |
| 4.8 | `movimentoController.ts:406-408` | `desde`/`ate` sem validação → `Invalid Date` → 500 |
| 4.9 | `aplicarMovimentos.ts` | Não valida sinal contra `tipo`: `PERDA` com quantidade positiva é aceita |
| 4.10 | `fichaTecnicaController.ts:230` | `detectarCiclo` roda fora da transação — dois saves concorrentes podem formar ciclo |
| 4.11 | `movimentoController.ts:325` | `registrarProducao` lê a ficha fora da transação — edição concorrente produz na proporção antiga |
| 4.12 | `migration.sql:131` | `ON DELETE SET NULL` em `StockMovement.orderId` emite UPDATE, que o trigger bloqueia — Order com movimento nunca pode ser excluído. Latente: nenhum caminho exclui Orders |
| 4.13 | `src/test/db.ts:12` | `limparEstoque` não trunca `Order`/`Product`/`Category`/`Tenant`; `foxdelivery_test` acumula entre execuções |
| 4.14 | `aplicarMovimentos.test.ts:154` | Teste de corrida sem barreira: ~1 falso-positivo em 20 execuções a frio |
| 4.15 | `prisma/migrations/20260827115615_estoque_lote/migration.sql:46` | `ON DELETE SET NULL` em `StockMovement.loteId` — mesma classe do 4.12: excluir um `StockLote` referenciado emite UPDATE em `StockMovement`, que o trigger bloqueia, e o erro nomeia "StockMovement" em vez de admitir que o problema é a exclusão do lote. `ON DELETE RESTRICT` diria a verdade. **Decisão (fix-final-C, 2026-08-27): não corrigido.** Nenhuma rota exclui `StockLote` hoje (latente, como o 4.12). Corrigir exigiria uma migration NOVA (esta FK já foi aplicada; migrations são imutáveis) e mexeria no teste `"detecta LOTE APAGADO"` em `invariante.test.ts`, que dropa e recria esta FK à mão com `ON DELETE SET NULL` — o próximo a encostar aqui pode reabrir esta decisão, mas precisa atualizar aquele teste junto. Documentado também como comentário em `prisma/schema.prisma` junto ao campo `StockMovement.lote`. |

---

## 5. A maior lacuna de testes

**O `createOrder` — o caminho que esta branch mais alterou — não tem teste ponta a
ponta.**

Dos três testes em `orderController.estoque.test.ts`, só o de validação 400 (linha
72) realmente chama o `createOrder`. Os dois que importam (linhas 27 e 51)
**reimplementam o pipeline inline** — `explodirFicha(consumoDoCarrinho(cart), fichas)`
seguido de uma chamada manual a `aplicarMovimentos` — contra um `Map` de fichas
montado à mão que nunca toca o `carregarFichas` nem a tabela `FichaTecnica`.

Eles testam uma afirmação sobre o algoritmo, não o código que roda em produção.
Nada exercita: o filtro por tenant do `carregarFichas`, o `.negated()` em
`orderController.ts:503`, o incremento de cupom agora dentro da transação, a ordem
socket-depois-do-commit, ou um rollback real de `order.create` + `cupons.update` +
movimentos juntos.

O `updateOrderStatus` está pior: **nenhum teste de endpoint**, só o
`estornarPedido` na camada de serviço. É exatamente por isso que os itens 3.3 e 3.4
sobreviveram a onze revisões de task.

**Três testes** dirigindo `createOrder` e `updateOrderStatus` pelas assinaturas
reais contra um banco semeado — caminho feliz, cancelamento, recancelamento —
teriam pego quatro dos itens da seção 3.

---

## 6. Duas decisões tomadas durante a execução que se mostraram erradas

Registradas porque o padrão importa mais que os casos.

**A guarda de custo foi posta na camada errada.** Durante a Task 5 foi identificado
que uma entrada sem custo valorizaria o estoque a zero para sempre, e a guarda foi
posta no `aplicarMovimentos` testando `custoUnitario === undefined`. A Task 10,
escrita depois, passa um `0` explícito e atravessa — reproduzindo exatamente a
falha que a guarda existia para impedir (item 3.1). A guarda pertence a onde a
**decisão** é tomada, não à primitiva.

**O escopo do `$disconnect` foi recortado por contagem, não por risco.** Os dois
casos do `orderController.ts` foram agrupados com os outros 34 do projeto e
adiados, quando na verdade rodam no mesmo client das novas transações (item 3.6).

O padrão comum: **corrigir a primitiva não impede o chamador de reintroduzir o
problema.** Aconteceu duas vezes nesta branch, em dois eixos diferentes —
concorrência (corrigido durante a execução) e valoração (não corrigido, item 3.1).

---

## 7. SQL cru que `prisma migrate dev` (shadow diff) pode apagar sem avisar

O schema Prisma não modela três objetos do subsistema de estoque — todos criados
por SQL cru dentro de uma migration, nunca representados em
`prisma/schema.prisma`:

| Objeto | Onde é criado | Por que Prisma não modela |
|---|---|---|
| Trigger `stock_movement_append_only` (bloqueia UPDATE/DELETE em `StockMovement`) | `20260825183444_estoque_insumo_ficha_tecnica/migration.sql` | Prisma não tem sintaxe para triggers |
| `stock_lote_sem_origem_unico` (índice único parcial, `WHERE "semOrigem" = true`) | `20260827115615_estoque_lote/migration.sql` | Prisma não modela índice parcial |
| `stock_movement_pedido_unico` (índice único parcial, `NULLS NOT DISTINCT`, `WHERE "orderId" IS NOT NULL`) | `20260827130000_estoque_movimento_pedido_unico_null_seguro/migration.sql` | Prisma não modela `NULLS NOT DISTINCT` nem índice parcial |

**O risco:** este ambiente não tem TTY (`prisma migrate dev` falha com "the
environment is non-interactive"), então toda migration da branch foi gerada via
`prisma migrate diff --from-migrations ... --to-schema-datamodel ... --shadow-database-url ...`
e aplicada com `prisma migrate deploy` — nunca `migrate dev`. Mas o dia em que
alguém (ou um ambiente com TTY) rodar `prisma migrate dev` de verdade, o Prisma
compara o schema.prisma contra o histórico de migrations via um banco-sombra: como
os três objetos acima não existem no `schema.prisma`, o Prisma os enxerga como
"drift" — coisas que estão no banco mas não deveriam — e o diff gerado por
`migrate dev` pode incluir um `DROP TRIGGER`/`DROP INDEX` para cada um, silenciosamente reabrindo o buraco que cada um fecha:

- sem o trigger, o razão deixa de ser append-only;
- sem `stock_lote_sem_origem_unico`, dois lotes virtuais concorrentes podem ser
  criados para o mesmo insumo (`garantirLoteVirtual`'s `ON CONFLICT` para de ter
  o que conflitar);
- sem `stock_movement_pedido_unico`, o double-credit do Important 1 (ver commit
  `fix-final-C`) volta a ser possível.

**Mitigação:** nenhuma automática — só este registro. Antes de rodar
`prisma migrate dev` neste projeto (ou aceitar um diff gerado por ele), confira
manualmente que os três objetos acima sobrevivem no SQL gerado; se o diff propuser
removê-los, edite a migration gerada para não incluir esses `DROP`s antes de
aplicar. O padrão já usado nesta branch (`migrate diff` + edição manual +
`migrate deploy`) evita o problema por completo — continuar usando esse padrão em
vez de `migrate dev` é a defesa mais simples.

---

## Apêndice — rastreabilidade

- **Spec:** `docs/superpowers/specs/2026-08-25-estoque-ficha-tecnica-design.md`
- **Plano:** `docs/superpowers/plans/2026-08-25-estoque-ficha-tecnica.md`
- **Ledger de execução** (todas as decisões tomadas, com justificativa):
  `.superpowers/sdd/2026-08-25-estoque-ficha-tecnica/progress.md` — não versionado
- **Base de comparação:** `0a90a6a` → `95fdf35`, 19 commits
