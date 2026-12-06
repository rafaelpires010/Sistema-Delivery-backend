# Pedido confiável e ordem dos grupos — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O servidor passa a decidir o preço e a validar as regras de escolha de complementos em unidades, guardando a quantidade de cada opção no pedido; e o lojista passa a ordenar os grupos que o cliente vê.

**Architecture:** Uma função pura de validação, com testes próprios, chamada pelos dois caminhos que criam pedido (delivery e balcão). Uma tabela de ligação explícita entre `Order_Product` e `Complement` com `quantidade` e preço congelado, substituindo a relação muitos-para-muitos implícita que não comporta repetição. Uma coluna `ordem` em `Complements` espelhando o que `Category.ordem` já faz.

**Tech Stack:** Node/Express/Prisma/Postgres (backend), React + Vite (loja), React (painel). Vitest nos três.

**Specs:**
- `docs/superpowers/specs/2026-12-04-pedido-confiavel-design.md`
- `docs/superpowers/specs/2026-12-04-ordem-dos-grupos-design.md`

**Nota de escopo:** são dois assuntos independentes num plano só. Eles compartilham o model `Complements`, a tela `Complements.tsx` do painel e a mesma janela de deploy, e a parte de ordenação são três tarefas. Separá-los custaria dois workspaces e dois ledgers para pouco ganho. As Tasks 1-3 são a ordenação e podem mergear sozinhas se as outras travarem.

## Global Constraints

- Comentários e identificadores em **português**. Um comentário explica **por quê**, não o quê.
- Comentários de código no backend **não usam acento** (convenção do repo). Strings que o usuário lê **usam acento**.
- Toda mensagem de erro que chega ao cliente é em português e **nomeia o grupo** e a regra violada.
- `git add` por caminho. **`git add -A` e `git add .` são proibidos** nos três repos.
- Toda mensagem de commit termina, após uma linha em branco, com:
  `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`
- Baselines: backend `npm test` = 71 arquivos / 917 testes (precisa `docker compose up -d postgres`; DB de teste `foxdelivery_test`). Loja `npm test` = 34, `npm run typecheck` limpo. Painel `npm run typecheck -p tsconfig.app.json` tem **baseline pré-existente de 8 erros** — não aumentar.
- `strictNullChecks` está **desligado** na loja e no painel.
- Piso de design (UI de produção): texto funcional ≥ 11px, corpo ≥ 14px, contraste WCAG AA, padding ≥ 12px em cartão com borda, foco visível.
- Toda rota nova ou tocada sob `/admin/:tenantSlug` leva `verifyJWT` **e** `exigirMembroDoTenant` (`src/middlewares/tenantMembership.ts`), e o `where` do Prisma é escopado por `id_tenant`. O review final da branch anterior achou seis rotas sem essa amarra; não criar a sétima.
- A rota pública de pedido continua **sem autenticação** — pedido de visitante é parte do produto. A proteção é não confiar no corpo.

## Review Focus

Classes de entrada que as specs implicam e que nenhum teste de tarefa exercita por padrão. Cada uma recebeu teste na tarefa dona do código:

1. **Opção de outro produto ou de outra loja no payload.** Hoje a checagem só confere que o id existe. Esperado: 400, não um complemento alheio cobrado. → Task 5.
2. **Payload com ids repetidos chegando ao backend novo** (loja velha durante a janela de deploy). Esperado: agrupar e somar, não recusar. → Task 7.
3. **Grupo sem regra configurada** (`min_escolha`/`max_escolha` nulos). Esperado: passar, não recusar por comparar com `null`. → Task 4.
4. **`max_por_opcao` nulo ou 1.** Esperado: tratar como "sem repetição", não como "zero permitido". → Task 4.
5. **Lista de reordenação com id de outra loja, ou incompleta.** Esperado: 400 e 409 respectivamente, nunca gravar metade. → Task 2.

---

# Parte A — Ordem dos grupos

### Task 1: Coluna `ordem` em `Complements` e leitura ordenada

**Files:**
- Modify: `prisma/schema.prisma` (model `Complements`)
- Create: `prisma/migrations/<timestamp>_ordem_dos_grupos/migration.sql`
- Modify: `src/controllers/complementsController.ts` (listagens de grupos)
- Modify: `src/controllers/productController.ts` (`getProductById`, `getProductsByTenantActive` — o `include` de `complements`)
- Test: `src/controllers/complementsController.ordem.test.ts`

**Interfaces:**
- Produz: coluna `Complements.ordem Int @default(0)`, índice `@@index([id_tenant, ordem])`.

- [ ] **Step 1: Escrever o teste que falha**

Em `complementsController.ordem.test.ts`, seguindo o estilo de `categoriesController.ordem.test.ts`:

```ts
it("lista os grupos por ordem, desempatando por id", async () => {
  // tres grupos: ordem 2, ordem 1, ordem 0 criados fora de ordem
  // espera ids na sequencia da coluna `ordem`
});

it("grupos empatados em ordem saem por id crescente", async () => {
  // dois grupos com ordem 0 (o default) — preserva a ordem de hoje
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

`npx vitest run src/controllers/complementsController.ordem.test.ts`
Esperado: FAIL — a coluna não existe.

- [ ] **Step 3: Adicionar a coluna ao schema**

`ordem Int @default(0)` em `Complements`, com `@@index([id_tenant, ordem])`. Comentário explicando que o default zero deixa todos empatados e o desempate por `id` preserva exatamente a ordem de hoje.

- [ ] **Step 4: Escrever a migration à mão**

`ALTER TABLE "Complements" ADD COLUMN "ordem" INTEGER NOT NULL DEFAULT 0;` mais o `CREATE INDEX`. Operação só de catálogo no PG 16 — sem reescrita de tabela.

- [ ] **Step 5: Aplicar e gerar**

`npx prisma migrate dev` e `npx prisma generate`.

- [ ] **Step 6: Adicionar `orderBy` em toda listagem de grupos**

`orderBy: [{ ordem: "asc" }, { id: "asc" }]` no controller de complementos e no `include: { complements: ... }` dos dois endpoints de produto. O desempate por `id` não é decoração: sem ele, grupos de mesma ordem voltam a depender do plano do Postgres.

- [ ] **Step 7: Rodar os testes**

`npx vitest run src/controllers/complementsController.ordem.test.ts` → PASS.
Depois `npm test` inteiro → 917 + os novos.

- [ ] **Step 8: Commit**

```bash
git add prisma/schema.prisma prisma/migrations src/controllers/complementsController.ts src/controllers/productController.ts src/controllers/complementsController.ordem.test.ts
git commit -m "feat: ordem explicita dos grupos de complementos"
```

---

### Task 2: Endpoint de reordenação de grupos

**Files:**
- Modify: `src/controllers/complementsController.ts`
- Modify: `src/routes/painel-delivery/admin.ts`
- Test: `src/controllers/complementsController.ordem.test.ts` (mesmo arquivo da Task 1)

**Interfaces:**
- Consome: `Complements.ordem` da Task 1.
- Produz: `PUT /admin/:tenantSlug/groups/reordenar`, corpo `{ ids: number[] }`, resposta: os grupos do tenant já ordenados.
- Produz: `export const reordenarGrupos = async (req: Request, res: Response)`.

**Modelo a copiar:** `reordenarCategorias` em `src/controllers/categoriesController.ts:376-430`. Mesma validação, mesmos códigos de status, mesma transação. Não reinventar — copiar e adaptar, inclusive os comentários que explicam por que lista parcial é recusada.

- [ ] **Step 1: Escrever os testes que falham**

```ts
it("grava a ordem na sequencia recebida", ...)           // 200, ordem = indice+1
it("recusa lista vazia ou nao-array", ...)               // 400
it("recusa ids repetidos", ...)                          // 400
it("recusa id de grupo de OUTRA loja", ...)              // 400, e nada gravado
it("recusa lista que nao cobre todos os grupos", ...)    // 409, e nada gravado
it("nao grava nada se a transacao falhar no meio", ...)  // ordem antiga intacta
it("lojista de outra loja nao reordena os grupos daqui", ...) // 403, nada gravado
```

Os dois últimos são os itens 5 do Review Focus e da regra de tenant.

- [ ] **Step 2: Rodar e confirmar que falham**

`npx vitest run src/controllers/complementsController.ordem.test.ts`

- [ ] **Step 3: Implementar `reordenarGrupos`**

Espelhando `reordenarCategorias`. A lista precisa cobrir **todos os grupos do tenant**; subconjunto é 409 com a mensagem explicando que a tela deve ser recarregada.

- [ ] **Step 4: Montar a rota**

Em `admin.ts`, com `verifyJWT` **e** `exigirMembroDoTenant`. Registrar **antes** de qualquer rota `/groups/:groupId`, senão `reordenar` é capturado como id.

- [ ] **Step 5: Rodar os testes** → PASS.

- [ ] **Step 6: Commit**

```bash
git add src/controllers/complementsController.ts src/routes/painel-delivery/admin.ts src/controllers/complementsController.ordem.test.ts
git commit -m "feat: endpoint de reordenacao dos grupos"
```

---

### Task 3: Painel — arrastar para ordenar os grupos

**Files:**
- Modify: `purple-delivery-dashboard/src/pages/Complements.tsx`
- Modify: `purple-delivery-dashboard/src/lib/useApi.ts`
- Modify: `purple-delivery-dashboard/src/types/Complements.ts`

**Interfaces:**
- Consome: `PUT /admin/:tenantSlug/groups/reordenar` da Task 2.
- Consome: `moverItem(lista, de, para)` e `mesmaOrdem(a, b)` de `src/lib/moverItem.ts` — já existem e têm teste. **Não reimplementar.**
- Produz: `reordenarGrupos(token, tenantSlug, ids): Promise<Complements[]>` em `useApi.ts`.

**Modelo a copiar:** `src/pages/Categories.tsx:205-310`. Rascunho local da ordem, flag de "ordem não salva", arrastar **e setas** (as setas são o caminho acessível — não omitir), botão de salvar explícito, e o cuidado já documentado lá de não sumir com os controles de ordem durante uma busca.

- [ ] **Step 1: Adicionar `ordem?: number` ao tipo `Complements`**

Opcional, pelo mesmo motivo que `destaque` é: o painel pode subir antes do backend.

- [ ] **Step 2: Adicionar `reordenarGrupos` ao `useApi.ts`**

Na interface **e** na implementação — o review da feature anterior pegou exatamente essa omissão: o tipo mentindo sobre o que a função aceita.

- [ ] **Step 3: Replicar a interação de `Categories.tsx`**

Mesmo mecanismo, mesmos textos de toast adaptados para "grupo". Teto de design vale: foco visível nas setas, alvo de toque ≥ 44px.

- [ ] **Step 4: Verificar no navegador**

Arrastar, usar as setas, salvar, recarregar e confirmar que a ordem voltou. Depois abrir a loja e confirmar que o cliente vê a mesma ordem.

- [ ] **Step 5: Typecheck**

`npm run typecheck -p tsconfig.app.json` → não mais que os 8 erros do baseline.

- [ ] **Step 6: Commit**

```bash
git add src/pages/Complements.tsx src/lib/useApi.ts src/types/Complements.ts
git commit -m "feat: ordenar os grupos de complementos no painel"
```

---

# Parte B — Pedido confiável

### Task 4: O validador de regras, puro e testado

**Files:**
- Create: `src/services/pedido/validarEscolhas.ts`
- Test: `src/services/pedido/validarEscolhas.test.ts`

**Interfaces:**
- Produz:

```ts
export type EscolhaDeOpcao = { id: number; quantidade: number };

export type GrupoParaValidar = {
  id: number;
  nome: string;
  titulo: string | null;
  min_escolha: number | null;
  max_escolha: number | null;
  max_por_opcao: number | null;
  items: { id: number; ativo: boolean }[];
};

export type Violacao = { grupo: string; mensagem: string };

export function validarEscolhas(
  grupos: GrupoParaValidar[],
  escolhas: EscolhaDeOpcao[]
): Violacao[];
```

Devolve `[]` quando está tudo certo. `grupo` em `Violacao` é o texto que o cliente lê — `titulo ?? nome`, a mesma regra que o cardápio usa.

**Regra de contagem:** `min_escolha` e `max_escolha` contam **unidades somadas**, não opções distintas. `max_por_opcao` limita quantas unidades da **mesma** opção; `null` ou `1` significam sem repetição.

- [ ] **Step 1: Escrever os testes que falham**

```ts
it("sem violacao quando tudo esta dentro das regras", ...)
it("soma unidades: 2 de uma opcao satisfazem minimo 2", ...)        // a decisao do lojista
it("soma unidades: 2+2 em duas opcoes violam maximo 2", ...)        // o bug relatado
it("grupo sem min nem max nao gera violacao", ...)                  // Review Focus 3
it("max_por_opcao nulo trata como sem repeticao", ...)              // Review Focus 4
it("max_por_opcao 1 recusa duas unidades da mesma opcao", ...)      // Review Focus 4
it("opcao que nao pertence a nenhum grupo do produto vira violacao", ...)  // Review Focus 1
it("opcao inativa vira violacao", ...)
it("quantidade zero ou negativa vira violacao", ...)
it("a mensagem nomeia o grupo pelo titulo quando ha titulo", ...)
it("a mensagem cai no nome quando titulo e nulo", ...)
it("acumula violacoes de grupos diferentes", ...)
```

- [ ] **Step 2: Rodar e confirmar que falham**

`npx vitest run src/services/pedido/validarEscolhas.test.ts`

- [ ] **Step 3: Implementar `validarEscolhas`**

Função pura, sem Prisma, sem `req`. O comentário do arquivo registra por que as regras contam unidades, citando a decisão do lojista de 2026-12-04 e o fato de o `schema.prisma` ter documentado "opções diferentes" antes.

- [ ] **Step 4: Rodar os testes** → PASS.

- [ ] **Step 5: Corrigir o comentário do schema**

Em `prisma/schema.prisma`, os comentários de `min_escolha`/`max_escolha` ainda dizem "quantas OPCOES DIFERENTES". Reescrever para unidades, registrando que a leitura antiga era a que o painel contradizia.

- [ ] **Step 6: Conferir o que isso significa para o iFood**

`src/services/ifood/montarPayloadItem.ts:161,165` mapeia `min_escolha`/`max_escolha`
direto para o `min`/`max` do grupo de opções do iFood. Mudar a semântica para
unidades muda o que esses números significam **do nosso lado**.

Verificar na documentação do iFood o que o `min`/`max` deles conta — seleções
ou unidades — e registrar a resposta num comentário em `montarPayloadItem.ts`.
Não alterar o mapeamento nesta tarefa; se houver divergência, é achado para o
review, não conserto de improviso. Declarar a incerteza se a documentação não
responder.

- [ ] **Step 7: Commit**

```bash
git add src/services/pedido/validarEscolhas.ts src/services/pedido/validarEscolhas.test.ts prisma/schema.prisma src/services/ifood/montarPayloadItem.ts
git commit -m "feat: validador de regras de escolha em unidades"
```

---

### Task 5: A ligação pedido↔opção com quantidade

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/<timestamp>_quantidade_na_opcao_do_pedido/migration.sql`
- Test: `src/controllers/orderController.quantidade.test.ts`

**Interfaces:**
- Produz: model explícito ligando `Order_Product` e `Complement`, com `quantidade Int` e `preco_unitario Float`, e `@@unique([<fk linha>, <fk opcao>])`.

**Por que explícita:** a relação implícita de hoje tem par único na tabela de junção, então "2x Cremosinho" não tem onde existir. O `preco_unitario` congela o preço resolvido no momento do pedido — hoje o valor das opções só existe dentro do total, e um reajuste faz um pedido antigo não fechar a conta.

- [ ] **Step 1: Escrever o teste que falha**

```ts
it("guarda duas unidades da mesma opcao numa linha so", ...)
it("guarda o preco unitario resolvido, nao o preco atual do produto", ...)
  // opcao com precoNoGrupo 0 grava 0, mesmo que o produto custe 12
```

- [ ] **Step 2: Rodar e confirmar que falha.**

- [ ] **Step 3: Trocar a relação implícita pela explícita no schema**

`Order_Product.complements` deixa de ser `Complement[]` e passa a ser a lista do model novo. Comentário explicando por que a implícita não servia.

- [ ] **Step 4: Escrever a migration à mão, com backfill**

Criar a tabela nova; copiar as linhas da tabela de junção implícita (`_ComplementToOrder_Product`) com `quantidade = 1` e `preco_unitario` resolvido por `COALESCE("Complement"."precoNoGrupo", "Product"."preco")`; só então remover a tabela antiga.

O backfill é **exato, não aproximado**: a junção implícita nunca permitiu par repetido, então nenhum pedido antigo pôde ter quantidade > 1.

- [ ] **Step 5: Aplicar, gerar, e conferir o backfill**

`npx prisma migrate dev`, `npx prisma generate`, e uma consulta conferindo que a contagem de linhas da tabela nova bate com a da antiga antes de dropar.

- [ ] **Step 6: Ajustar todo lugar que lê `orderProduct.complements`**

`getAllOrders`, `getOrderById`, `getAllOrdersByUserAndTenant`, `getGuestOrderByToken` e o que mais o compilador apontar. A forma mudou: o item agora tem `quantidade` e o complemento está um nível abaixo.

- [ ] **Step 7: Rodar `npm test` inteiro** — esta tarefa mexe no formato que metade dos testes de pedido lê.

- [ ] **Step 8: Commit**

```bash
git add prisma/schema.prisma prisma/migrations src/controllers src/controllers/orderController.quantidade.test.ts
git commit -m "feat: quantidade e preco congelado na opcao do pedido"
```

---

### Task 6: `createOrder` — preço do banco e regras validadas

**Files:**
- Modify: `src/controllers/orderController.ts:376-440`
- Test: `src/controllers/orderController.preco.test.ts`
- Test: `src/controllers/orderController.regras.test.ts`

**Interfaces:**
- Consome: `validarEscolhas` (Task 4) e a ligação com quantidade (Task 5).

**As três mudanças:**

1. `itemPrice` passa a começar em `product.preco` — a linha **já lida do banco** em `:377`. O campo `preco` sai da interface `CartProduct` para ninguém usar de novo por engano.
2. O preço de cada opção é multiplicado pela quantidade.
3. `validarEscolhas` roda antes de gravar; violação vira 400.

- [ ] **Step 1: Escrever os testes que falham**

Em `orderController.preco.test.ts`:

```ts
it("ignora o preco que veio no corpo e usa o do banco", ...)
  // corpo diz preco 0.01, produto custa 59.90 → pedido total usa 59.90
it("multiplica o preco da opcao pela quantidade", ...)
it("opcao com precoNoGrupo 0 nao soma, mesmo em quantidade 2", ...)
```

Em `orderController.regras.test.ts`:

```ts
it("recusa 4 unidades num grupo de maximo 2", ...)   // 400, o bug relatado
it("aceita 2 unidades da mesma opcao quando max_por_opcao e 2", ...)  // 200
it("a mensagem de erro nomeia o grupo", ...)
it("recusa opcao de outro produto", ...)             // Review Focus 1
it("nao grava pedido nenhum quando a validacao falha", ...)
```

O primeiro de `preco.test.ts` é o teste que prova o furo fechado; ele deve falhar no código de hoje.

- [ ] **Step 2: Rodar e confirmar que falham.**

- [ ] **Step 3: Implementar as três mudanças.**

- [ ] **Step 4: Reescrever o comentário de `:416-425`**

Ele afirma hoje que a conta é "a AUTORIDADE" e que o total nunca é aceito como veio — verdade só para as opções. Reescrever para dizer o que passa a ser verdade, e registrar que a versão anterior do comentário escondia o furo.

- [ ] **Step 5: Rodar os dois arquivos e depois `npm test`.**

- [ ] **Step 6: Commit**

```bash
git add src/controllers/orderController.ts src/controllers/orderController.preco.test.ts src/controllers/orderController.regras.test.ts
git commit -m "fix: preco do pedido vem do banco e as regras valem no servidor"
```

---

### Task 7: Tolerar ids repetidos durante a janela de deploy

> **Esta tarefa roda ANTES da Task 6.** Ela entrega só a função pura e a
> chamada na entrada do `createOrder`; a Task 6 então reescreve preço e
> validação já em cima do formato agrupado. Na ordem inversa, a Task 6
> escreveria uma conta sobre ids repetidos que a Task 7 desmancharia em
> seguida. O teste de controller que prova a venda com repetição pertence à
> Task 6, porque depende da conta que ela conserta.

**Files:**
- Modify: `src/controllers/orderController.ts`
- Test: `src/controllers/orderController.compatibilidade.test.ts`

**Interfaces:**
- Produz: `export function agruparEscolhas(bruto: unknown[]): EscolhaDeOpcao[]` em `src/services/pedido/agruparEscolhas.ts`, com teste próprio.

**Por quê:** o backend sobe antes da loja. Durante a janela, a loja em produção ainda manda ids repetidos (`[7, 7]`). Sem isto, toda venda com repetição quebra — e hoje já quebra, então seria consertar e desconsertar no mesmo deploy.

- [ ] **Step 1: Escrever os testes que falham**

```ts
it("agrupa ids repetidos somando quantidade", ...)         // [7,7,9] → [{7,2},{9,1}]
it("aceita o formato novo com quantidade", ...)            // [{id:7,quantidade:2}]
it("aceita os dois formatos misturados", ...)
it("ignora entrada sem id", ...)
```

O teste de nível de controller — `it("pedido com ids repetidos e aceito e cobrado pela soma", ...)`, Review Focus 2 — **pertence à Task 6**, que é quem conserta a conta.

- [ ] **Step 2: Rodar e confirmar que falham.**

- [ ] **Step 3: Implementar `agruparEscolhas` e chamá-la na entrada do `createOrder`.**

A partir daí o controller só conhece o formato agrupado.

- [ ] **Step 4: Rodar os testes** → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/pedido/agruparEscolhas.ts src/services/pedido/agruparEscolhas.test.ts src/controllers/orderController.ts src/controllers/orderController.compatibilidade.test.ts
git commit -m "feat: aceita ids repetidos da loja antiga agrupando por quantidade"
```

---

### Task 8: Estoque multiplica pela quantidade

**Files:**
- Modify: `src/services/estoque/explodirFicha.ts:9-18`
- Modify: `src/services/estoque/types.ts:20`
- Test: `src/services/estoque/explodirFicha.test.ts`

**Por quê:** `consumoDoCarrinho` hoje empurra uma baixa por **entrada do array**, e funciona só porque a loja repete o id. Mudado o formato, sem esta tarefa o estoque para de contar repetições — e ninguém nota até a contagem do mês. É o anti-objetivo 2 da spec.

- [ ] **Step 1: Escrever o teste que falha**

```ts
it("duas unidades de uma opcao baixam duas do insumo", ...)
it("multiplica pela quantidade do item tambem", ...)
  // 2 pizzas x 2 bacons = 4 bacons
```

- [ ] **Step 2: Rodar e confirmar que falha** — com o código de hoje, a primeira dá 1.

- [ ] **Step 3: `selectedComplements` em `types.ts` ganha `quantidade: number`; `consumoDoCarrinho` multiplica `item.qt * c.quantidade`.**

A forma passa a ser `selectedComplements?: { product: { id: number }; quantidade: number }[]`.

**Atenção à costura:** `agruparEscolhas` (Task 7) devolve `{ id, quantidade }`,
onde `id` é o id do **complemento** — mas o estoque precisa do id do **produto**
por trás da opção. Quem junta as duas coisas é o `createOrder`, que já lê os
complementos com `include: { product: true }`. É ele que monta a lista acima
antes de chamar `consumoDoCarrinho`. Sem isso o estoque recebe id de complemento
onde espera id de produto, e baixa o insumo errado — silenciosamente.

- [ ] **Step 4: Rodar os testes** → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/estoque/explodirFicha.ts src/services/estoque/types.ts src/services/estoque/explodirFicha.test.ts
git commit -m "fix: estoque baixa pela quantidade da opcao, nao por entrada repetida"
```

---

### Task 9: Balcão usa o mesmo validador

**Files:**
- Modify: `src/controllers/balcaoController.ts:120-140`
- Test: `src/controllers/balcaoController.regras.test.ts`

**Por quê:** a regra tem que existir num lugar só. O balcão já decide preço no servidor (é o caminho correto que o delivery vai copiar), mas não valida escolha nenhuma.

- [ ] **Step 1: Escrever os testes que falham**

```ts
it("recusa venda de balcao que fura o maximo do grupo", ...)
it("a mensagem nomeia o grupo", ...)
it("venda dentro das regras continua passando", ...)
```

- [ ] **Step 2: Rodar e confirmar que falham.**

- [ ] **Step 3: Chamar `validarEscolhas` antes de gravar a venda.**

- [ ] **Step 4: Rodar `npm test`** — o balcão tem suíte própria e grande.

- [ ] **Step 5: Commit**

```bash
git add src/controllers/balcaoController.ts src/controllers/balcaoController.regras.test.ts
git commit -m "feat: balcao valida as mesmas regras de escolha do delivery"
```

---

### Task 10: Loja — manda quantidade e respeita o teto em unidades

**Files:**
- Modify: `delivery-hub-multitenant/src/pages/ProductDetail.tsx`
- Modify: `delivery-hub-multitenant/src/pages/Checkout.tsx:505-520`
- Modify: `delivery-hub-multitenant/src/lib/vitrineDoProduto.ts`
- Modify: `delivery-hub-multitenant/src/types/Product.ts`
- Test: `delivery-hub-multitenant/src/lib/vitrineDoProduto.test.ts`

**Interfaces:**
- Consome: `contagemDoGrupo(selecao)` em `vitrineDoProduto.ts`, criada na onda de correção da vitrine. **É o único lugar onde a contagem vive** — por isso o flip abaixo é uma função, não uma caçada.

**O flip:** `contagemDoGrupo` passa a **somar `quantity`** em vez de contar entradas. Isso muda, de uma vez, `areAllRulesMet`, `marcarObrigatorio`, `pendenciaObrigatoria` e o teto do `+`.

**Atenção:** dois testes de `vitrineDoProduto.test.ts` foram verificados por mutação para **falhar** sob a regra de unidades (`"conta opcoes distintas, nao a soma das quantidades"`). Eles não estão errados — estão certos sobre a regra antiga. Invertê-los é parte da tarefa, e cada um deve virar um teste que falha sob a regra de **distintas**.

- [ ] **Step 1: Inverter os testes da contagem**

```ts
it("soma as quantidades: uma opcao com quantidade 2 satisfaz minimo 2", ...)
it("soma as quantidades: duas opcoes com quantidade 2 passam de maximo 2", ...)
```

- [ ] **Step 2: Rodar e confirmar que falham.**

- [ ] **Step 3: `contagemDoGrupo` soma `quantity`.**

- [ ] **Step 4: Verificar por mutação** — voltar a contar entradas e confirmar que os dois testes novos falham.

- [ ] **Step 5: O teto cede lugar em vez de travar**

Pedido do lojista em 2026-12-05, vendo a tela: hoje o `+` simplesmente trava
quando o grupo enche, e o cliente não descobre que precisa diminuir outra opção
antes. O grupo passa a **ceder lugar**.

Criar em `src/lib/vitrineDoProduto.ts`, com teste próprio:

```ts
export function somarNoGrupo(
  grupo: ComplementGroup,
  selecao: { itemId: number; quantity: number }[],
  itemId: number
): { itemId: number; quantity: number }[]
```

A regra, em ordem:

1. Se o item já está em `max_por_opcao`, **devolve a seleção intacta**. Ceder
   lugar não ajuda: o limite é daquela opção, não do grupo.
2. Se somar uma unidade ultrapassaria `max_escolha` (soma de unidades), tira
   **uma** unidade da opção que está na seleção há mais tempo entre as
   diferentes do `itemId` — a primeira entrada do array, que é a ordem de
   primeira escolha, porque `handleComplementChange` remove a entrada quando a
   quantidade chega a zero.
3. Então soma a unidade no `itemId`.

Nunca tira do próprio `itemId`, e o total do grupo nunca passa de
`max_escolha`.

Testes (os dois primeiros são o caso do lojista):

```ts
it("no teto, somar outra opcao tira uma unidade da mais antiga", ...)
  // max 2: [Cheddar 2] + Cremosinho → [Cheddar 1, Cremosinho 1]
it("somar de novo continua cedendo ate o outro sair", ...)
  // → [Cremosinho 2], e Cheddar some da selecao
it("opcao no max_por_opcao nao soma e nao tira de ninguem", ...)
it("abaixo do teto soma sem tirar nada", ...)
it("max_escolha nulo nunca cede lugar", ...)
it("cede da primeira entrada quando ha tres opcoes marcadas", ...)
```

`ProductDetail.tsx` passa a chamar `somarNoGrupo` no `+`, e o botão **deixa de
ficar desabilitado** por causa de `max_escolha` — só por `max_por_opcao`. Vale
igual para os cartões da vitrine, que usam o mesmo `handleComplementChange`.

- [ ] **Step 6: Parar de repetir ids no payload**

`finalSelectedComplements` passa a carregar `{ ...item, quantidade }` uma vez por opção, e `Checkout.tsx:510` envia `{ id, quantidade }`. `Product.selectedComplements` muda de tipo junto.

- [ ] **Step 7: Mostrar o erro do servidor**

Se o pedido voltar 400 com violações, mostrar a mensagem do servidor, não um texto genérico — ela nomeia o grupo.

- [ ] **Step 8: Verificar no navegador**

Loja de teste `vitrine-teste`, produto 65, em 375px e desktop: tentar passar do teto e confirmar que o `+` trava; mandar 2 da mesma e confirmar que o pedido fecha e cobra o dobro.

- [ ] **Step 9: `npm test` e `npm run typecheck`.**

- [ ] **Step 10: Commit**

```bash
git add src/pages/ProductDetail.tsx src/pages/Checkout.tsx src/lib/vitrineDoProduto.ts src/lib/vitrineDoProduto.test.ts src/types/Product.ts
git commit -m "feat: loja manda quantidade e respeita o teto em unidades"
```

---

### Task 11: A quantidade aparece na comanda e na tela do pedido

**Files:**
- Modify: `src/services/impressao/pedidoParaNota.ts`
- Modify: `delivery-hub-multitenant/src/pages/Orders.tsx`, `src/pages/Cart.tsx`, `src/components/CartDrawerContent.tsx`
- Test: o teste do template de comanda

**Por quê:** guardar a quantidade e não mostrá-la deixa a cozinha montando o lanche errado — que é o único lugar onde esse bug custa comida.

- [ ] **Step 1: Escrever o teste que falha**

`it("comanda mostra 2x quando a opcao tem quantidade 2", ...)` e `it("omite o 1x quando a quantidade e 1", ...)` — "1x Cheddar" polui uma comanda de 42 colunas.

- [ ] **Step 2: Rodar e confirmar que falha.**

- [ ] **Step 3: Renderizar o prefixo de quantidade na comanda e nas telas da loja.**

- [ ] **Step 4: Rodar os testes dos dois repos.**

- [ ] **Step 5: Commit** (um por repo).

---

### Task 12: Painel — o texto que descreve a regra

**Files:**
- Modify: `purple-delivery-dashboard/src/pages/Complements.tsx`

**Por quê:** o formulário do grupo explica a regra ao lojista, e depois do flip
ele passa a descrever o comportamento errado. Hoje, sob "Máximo da mesma
opção", está escrito: *"O máximo acima continua contando opções **diferentes**."*
Essa frase vira falsa — e foi justamente ela que o lojista leu de um jeito e o
código de outro, que é como este bug nasceu.

- [ ] **Step 1: Reescrever os três textos**

1. A ajuda de "Máximo de escolhas" (hoje "Até N opções por pedido") passa a
   falar em **unidades no total**.
2. A ajuda de "Máximo da mesma opção" perde a frase sobre opções diferentes e
   passa a dizer que é um sub-limite dentro do total.
3. A frase-resumo no rodapé do formulário ("Precisa escolher ao menos 2, até 2
   opções, podendo levar até 2 vezes a mesma") passa a descrever unidades.

O resumo é a frase que o lojista mais lê: ela tem que casar, palavra por
palavra, com o que o servidor recusa.

- [ ] **Step 2: Conferir no navegador** com um grupo 2/2/2 e um grupo sem
      limites, que a frase-resumo faz sentido nos dois.

- [ ] **Step 3: Typecheck** — não mais que os 8 erros do baseline.

- [ ] **Step 4: Commit**

```bash
git add src/pages/Complements.tsx
git commit -m "fix: o formulario do grupo passa a descrever a regra em unidades"
```

---

## Ordem de deploy

1. **Backend**, com backup do banco, **fora do pico**. As Tasks 5 e 7 tornam isso seguro: a loja em produção continua mandando ids repetidos e o servidor agrupa.
2. **Loja** (Vercel, automático ao mergear `main`).
3. **Painel** (Vercel, automático).

A validação passa a valer para **todas as lojas** no passo 1. Antes de subir, vale rodar uma varredura dos grupos existentes procurando configuração que recusaria pedido legítimo — `min_escolha` maior que a soma possível de `max_por_opcao`, por exemplo. Essa varredura é um script descartável, não precisa entrar no repo.
