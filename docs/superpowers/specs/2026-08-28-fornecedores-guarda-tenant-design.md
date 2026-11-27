# Fornecedores + Guarda de Tenant — Design

**Data:** 2026-08-28
**Projetos cobertos:** P0 (guarda de tenant) e P1 (subsistema Fornecedores)
**Repositórios:** `Sistema-Delivery-backend` e `purple-delivery-dashboard`
**Origem:** aplicação do design Figma "Estocaê — Controle de Estoque Inteligente"
(`YpaVVZU5E30u6oz2PjtwJ8`) ao módulo de estoque

---

## 1. Contexto

O pedido original foi "aplicar o design do Figma na parte de estoque". O arquivo
Figma é um sistema de estoque completo e independente (12 telas: Dashboard,
Estoque, Produto, Produto Adicionar/Editar, Produto Importar, Fornecedores,
Fornecedores Adicionar/Editar, Movimentações, Sistema, Login, Cadastro, Docs),
desenhado sobre um domínio de **produtos e fornecedores**.

O módulo de estoque deste projeto tem outro domínio: **insumos, ficha técnica,
lotes e produção**, com um razão append-only como fonte de verdade. As telas não
mapeiam 1 para 1, e vários elementos do Figma conflitam diretamente com o que já
está construído (seção 9).

O escopo escolhido foi o redesign completo com telas novas, o que são subsistemas
independentes. Foi decomposto em cinco projetos; esta spec cobre os dois
primeiros.

### 1.1 Decomposição acordada

| # | Projeto | Camadas | Depende de |
|---|---|---|---|
| **P0** | Guarda de tenant (pendências §2.2 + §3.8) | backend | — |
| **P1** | Fornecedores: modelo, CRUD, lista, formulário | backend + frontend | P0 |
| P2 | Tela Estoque repaginada: KPIs, colunas, busca, paginação | frontend + leitura | P1 |
| P3 | Movimentações: formulário inline, histórico paginado | frontend + §3.9 | P0 |
| P4 | Configurações de estoque + alertas | backend + frontend | — |

P2, P3 e P4 recebem specs próprias. Nada nesta spec depende delas.

### 1.2 Decisões que moldam tudo abaixo

Tomadas antes desta spec e registradas aqui porque cada seção as pressupõe:

1. **Fidelidade visual: estrutura do Figma, visual do app.** Layout, hierarquia,
   colunas, cards de KPI e telas novas vêm do Figma. Paleta e tokens continuam
   os do app (roxo, shadcn). A tabela de Insumos **mantém a densidade atual** —
   `InsumosTab.tsx:20-42` documenta que é decisão do usuário, já reafirmada uma
   vez, e esta spec não a toca.
2. **P0 antes de P1.** Toda rota de escrita nova nasceria com o furo de §2.2, e
   no razão append-only o dano é indelével.
3. **O vínculo com fornecedor mora no lote (fato) e a preferência no insumo.**
   Ver seção 4.2.
4. **Importação de planilha está fora de escopo** — cortada do pedido pelo
   usuário. Nenhuma tela `/estoque/importar`, nenhum parser.

---

## 2. Objetivo

Ao fim deste trabalho:

- Nenhuma rota de estoque aceita um JWT de outro tenant, leitura ou escrita.
- Todo lançamento manual no razão registra **quem** o fez.
- Existe um cadastro de fornecedores com lista, KPIs e formulário completo.
- Uma entrada por compra pode registrar de quem a mercadoria veio, e esse
  registro é histórico — trocar o fornecedor de um insumo não reescreve o
  passado.

Não é objetivo desta spec repaginar as telas existentes de estoque (P2/P3) nem
resolver os outros itens das pendências.

---

## 3. P0 — Guarda de tenant

### 3.1 O problema

`src/middlewares/jwt.ts:14-35` valida o token e carrega o usuário em `req.user`,
mas **nunca verifica que ele pertence ao `:tenantSlug` da rota**. Cada controller
escopa suas queries pelo slug — isto é, pelo slug que o chamador escolher.

Hoje há **15 rotas** de estoque em `src/routes/painel-delivery/admin.ts:346-380`,
todas com `verifyJWT` e nenhuma com checagem de pertencimento.

> O documento de pendências §2.2 diz "13 rotas em `admin.ts:344-366`". O arquivo
> cresceu desde então: `insumos/:insumoId/uso`, `estoque/reconciliacao` e
> `estoque/alertas` entraram depois. **O número correto hoje é 15**, e a
> implementação deve contar as rotas no arquivo em vez de confiar no 13.

Cinco dessas rotas escrevem no razão append-only (`estoque/entrada`, `perda`,
`ajuste`, `producao`, e as duas de ficha que alteram o que a produção consome).
Linhas gravadas no razão de outro tenant **não podem ser removidas** — só
compensadas por contra-movimento.

### 3.2 A correção

O padrão correto já existe neste repositório, em
`src/controllers/vendasController.ts:284-295`. Ele é extraído para um middleware
compartilhado.

**Novo arquivo:** `src/middlewares/tenantMembership.ts`

```ts
export const exigirMembroDoTenant = async (
  req: ExtendedRequest, res: Response, next: NextFunction
) => {
  const { tenantSlug } = req.params;
  if (!req.user) return res.status(401).json({ error: "Acesso negado" });

  const userTenant = await prisma.userTenant.findFirst({
    where: { userId: req.user.id, tenant: { slug: tenantSlug } },
    select: { id: true, tenantId: true },
  });

  if (!userTenant) {
    return res.status(403).json({ error: "Usuário sem acesso ao tenant" });
  }

  req.userTenantId = userTenant.id;
  req.tenantId = userTenant.tenantId;
  next();
};
```

**Roda sempre depois de `verifyJWT`**, que é quem popula `req.user`. A ordem na
cadeia do Express é a garantia; um `req.user` ausente devolve 401 em vez de
estourar.

**`src/types/extended-request.ts`** ganha `userTenantId?: number`. O campo
`tenantId?: number` já existe e passa a ser preenchido.

### 3.3 Onde aplicar

Nas **15** rotas de `admin.ts:346-380`, **leituras incluídas**. Um
`GET /:tenantSlug/insumos` de outro tenant vaza saldo, custo médio e a lista
completa de insumos; restringir a guarda às escritas fecharia metade do problema.

E nas **4 rotas novas** de fornecedor da seção 5.

### 3.4 Efeito colateral desejado: §3.8

`StockMovement.userTenantId` existe no schema, é aceito por `aplicarMovimentos`,
e **nenhum chamador o passa hoje** — um razão de auditoria sem ator.

Há 6 call sites de `aplicarMovimentos`. Eles se dividem em dois grupos, e a
distinção importa:

| Call site | Origem | `userTenantId` |
|---|---|---|
| `movimentoController.ts:146` (entrada) | operador no painel | **passa** `req.userTenantId` |
| `movimentoController.ts:194` (perda) | operador no painel | **passa** `req.userTenantId` |
| `movimentoController.ts:287` (ajuste) | operador no painel | **passa** `req.userTenantId` |
| `movimentoController.ts:446` (produção) | operador no painel | **passa** `req.userTenantId` |
| `orderController.ts:546` (venda) | pedido do cliente | fica `null` |
| `estornarPedido.ts:47` (estorno) | mudança de status do pedido | fica `null` |

Os dois últimos **não têm operador** — quem originou o movimento é o pedido, e
`StockMovement.orderId` já o registra. Preenchê-los exigiria autenticar
`orderRouter.ts:28`, que é o item §2.1 das pendências e não está nesta spec.

Ou seja: §3.8 fica resolvido para os quatro lançamentos manuais, que são
exatamente os que uma auditoria precisa atribuir a uma pessoa. Quando o documento
de pendências for atualizado, deve ser registrado assim — **não** como "§3.8
resolvido".

### 3.5 O que P0 deliberadamente não faz

- **Não** corrige `admin.ts:155-164` (§2.3), as 4 rotas de edição de tenant com
  o `verifyJWT` **depois** do controller, portanto abertas. É um reorder de uma
  linha cada, mas é edição de tenant, não estoque. Fica como oferta ao usuário.
- **Não** corrige §2.1 (`orderRouter.ts:28` sem autenticação nenhuma).
- **Não** toca em §1.1 (o `dist/` versionado não contém a feature). Ver seção 10.

---

## 4. P1 — Modelo de dados

### 4.1 `Fornecedor`

Campos derivados diretamente do formulário do Figma (`110:755`), agrupados nas
mesmas três seções que ele desenha.

```prisma
enum StatusFornecedor {
  ATIVO
  INATIVO
  PENDENTE
}

model Fornecedor {
  id                 Int              @id @default(autoincrement())
  tenant             Tenant           @relation(fields: [tenantId], references: [id])
  tenantId           Int

  // Informações básicas
  codigo             String?          // "FOR-001"; normalizado, nunca ""
  nome               String
  cnpj               String?          // normalizado, nunca ""
  tipo               String?          // lista fechada, validada em código (4.4)
  categoria          String?          // texto livre; o form sugere Category (4.4)
  status             StatusFornecedor @default(ATIVO)

  // Informações de contato
  pessoaContato      String
  email              String
  telefone           String
  endereco           String?
  cidade             String?
  uf                 String?

  // Informações adicionais
  condicoesPagamento String?
  fornecedorDesde    DateTime?
  observacoes        String?

  created_at         DateTime         @default(now())
  updated_at         DateTime         @updatedAt

  lotes              StockLote[]
  insumosPadrao      Insumo[]         @relation("FornecedorPadrao")

  @@unique([tenantId, nome])
  @@unique([tenantId, codigo])
  @@unique([tenantId, cnpj])
  @@index([tenantId])
}
```

Obrigatórios (marcados com `*` no Figma): `nome`, `pessoaContato`, `email`,
`telefone`, `tipo`. Todo o resto é opcional.

`status` é enum de banco, não booleano `ativo`, porque o Figma tem **três**
estados (Ativo / Inativo / Pendente) e a lista tem um KPI para cada.

**`Tenant` ganha a back-relation `fornecedores Fornecedor[]`.** Não é opcional:
`schema.prisma:151-155` mostra que cada modelo de estoque já tem a sua
(`insumos`, `stocks`, `stockMovements`, `stockLotes`), e o Prisma recusa validar
uma relação sem o lado oposto.

**`codigo` é manual e opcional, nunca gerado.** O `ID: FOR-001` do Figma é o
`codigo` digitado pelo usuário, exibido quando existe e omitido quando não —
mesma escolha que `Insumo.codigo` já fez. Gerar sequencial por tenant exigiria
uma sequence por tenant ou um `MAX()+1` sujeito a corrida, e nenhuma tela precisa
que todo fornecedor tenha código.

### 4.2 Onde o vínculo mora

Decisão: **o fato no lote, a preferência no insumo.**

```prisma
model StockLote {
  // ... campos existentes
  fornecedor    Fornecedor?  @relation(fields: [fornecedorId], references: [id], onDelete: Restrict)
  fornecedorId  Int?
}

model Insumo {
  // ... campos existentes
  fornecedorPadrao    Fornecedor?  @relation("FornecedorPadrao", fields: [fornecedorPadraoId], references: [id], onDelete: SetNull)
  fornecedorPadraoId  Int?
}
```

**`StockLote.fornecedorId` é o fato.** Fica na mesma linha que já guarda
`custoUnitario`, `quantidadeInicial` e `validade` — tudo que é verdade sobre
aquela remessa específica. Permite responder "quanto comprei da Distribuidora
Alfa em julho" e "qual o custo médio por fornecedor".

**`Insumo.fornecedorPadraoId` é só preferência.** Serve para pré-preencher o
formulário de entrada por compra. Nada de histórico depende dele.

**Por que não apenas no insumo:** trocar o fornecedor de um insumo faria todas as
compras passadas parecerem vir do fornecedor novo. Em junho comprei da Alfa, em
julho troco para a Beta, e junho passa a dizer Beta. Num sistema cujo razão é
append-only exatamente para que histórico não seja reescritível, guardar o
fornecedor num campo mutável do insumo reabriria pela porta dos fundos a
reescrita que o trigger fecha pela frente.

**`ON DELETE RESTRICT` no lote, e isto não é detalhe.** `SET NULL` apagaria
silenciosamente de quem veio a mercadoria, e `StockLote` — ao contrário de
`StockMovement` — **não tem trigger** para barrar o UPDATE. É a mesma classe de
armadilha dos itens §4.12 e §4.15 das pendências, com o agravante de que ali o
trigger transforma o dano em erro, e aqui não haveria erro nenhum.

`RESTRICT` significa: **fornecedor com lote não pode ser excluído.** Consequência
de produto na seção 6.2.

**`ON DELETE SET NULL` no insumo é o certo**, pelo motivo simétrico: preferência
mutável, nenhuma história perdida.

**Ambos nullable, obrigatoriamente.** Os lotes que já existem não têm fornecedor
e não há como inventar um; o lote virtual (`semOrigem: true`) nunca terá. Nenhum
backfill é possível nem desejável.

### 4.3 Normalização de `codigo` e `cnpj`

Os dois entram nos `@@unique` e os dois são opcionais. No Postgres `NULL` não
colide, mas `""` colide — dois fornecedores salvos com CNPJ em branco quebrariam
o unique.

Reaproveitar o padrão que `insumoController.ts` já usa em `normalizarCodigo`
(string vazia ou só espaço vira `null`, nunca `""`), aplicado a **ambos** os
campos. A função é extraída para um util compartilhado, já que passa a ter três
consumidores — resolvendo parte do §4.5 (duplicação) de graça.

### 4.4 `tipo` e `categoria`

**`tipo` é String validada em código**, não enum de banco. Mesmo padrão de
`UNIDADES_VALIDAS` em `insumoController.ts:9`: uma lista `const` no controller,
validada na entrada, devolvendo 400 no que não reconhece. Mudar a lista não exige
migration.

Valores: `Distribuidor`, `Produtor`, `Atacadista`, `Importador`, `Serviços`.

**`categoria` é texto livre no backend**, sem lista fechada. Quem sugere os
valores é o formulário, que oferece os nomes das `Category` que o tenant já tem
cadastradas (via `GET /admin/:slug/categories`, que já existe — usado por
`useApi.ts:410`) em vez de inventar uma segunda taxonomia.

A validação fica no formulário e não no backend de propósito: fechar a lista no
servidor exigiria resolver `Category` a cada gravação de fornecedor, criando o
acoplamento entre fornecedor e catálogo de produtos que a seção 10 recusa. Com um
tenant sem categoria nenhuma cadastrada, o campo cai para texto livre — é
opcional, e não vale bloquear o cadastro do fornecedor por causa dele.

### 4.5 Migration — caminho obrigatório

O item §7 das pendências é uma restrição dura, não uma recomendação. O
`schema.prisma` **não modela** três objetos criados por SQL cru:

| Objeto | O que protege |
|---|---|
| trigger `stock_movement_append_only` | o razão ser append-only |
| `stock_lote_sem_origem_unico` | um único lote virtual por insumo |
| `stock_movement_pedido_unico` | double-credit no estorno |

`prisma migrate dev` os enxerga como drift e o diff gerado **pode incluir um
`DROP` para cada um**, silenciosamente. Além disso este ambiente não tem TTY e
`migrate dev` falha de saída.

**A migration desta spec vai por:** `prisma migrate diff --from-migrations
--to-schema-datamodel --shadow-database-url` → **inspeção manual do SQL gerado**,
conferindo que nenhum `DROP TRIGGER` ou `DROP INDEX` dos três apareceu →
`prisma migrate deploy`. Mesmo caminho das outras quatro migrations da branch.

Conteúdo esperado: `CREATE TYPE "StatusFornecedor"`, `CREATE TABLE "Fornecedor"`,
três índices unique, duas colunas nullable (`StockLote.fornecedorId`,
`Insumo.fornecedorPadraoId`) e duas FKs — uma `RESTRICT`, uma `SET NULL`.
**Nenhum `UPDATE` e nenhum backfill.** Se o SQL gerado contiver mais que isso, a
migration é editada antes de aplicar.

---

## 5. P1 — API

Novo `src/controllers/fornecedorController.ts`, seguindo as convenções dos
controllers de estoque: helper `tenantPorSlug`, resposta curada, `Decimal`
serializado como string.

| Método | Rota | Comportamento |
|---|---|---|
| `GET` | `/:tenantSlug/fornecedores` | Lista completa + contagem de insumos por fornecedor |
| `POST` | `/:tenantSlug/fornecedores` | Cria |
| `PUT` | `/:tenantSlug/fornecedores/:id` | Atualiza, `status` incluído |
| `DELETE` | `/:tenantSlug/fornecedores/:id` | Só sem lote; com lote → 409 |

Todas com `verifyJWT` **e depois** `exigirMembroDoTenant`, **antes** do
controller. O §2.3 documenta o que acontece quando essa ordem é invertida: o
controller responde e o middleware nunca barra.

### 5.1 `GET` — forma da resposta

Um `$queryRaw` com `LEFT JOIN` agregando a contagem de insumos:

```
id, codigo, nome, cnpj, tipo, categoria, status,
pessoaContato, email, telefone, endereco, cidade, uf,
condicoesPagamento, fornecedorDesde, observacoes,
insumosCount
```

**Sem `tenantId`, sem `created_at`, sem `updated_at`.** O §4.6 registra que
`criarInsumo` e `atualizarInsumo` devolvem o modelo cru enquanto `listarInsumos`
devolve forma curada. Este controller devolve a **mesma forma curada nas três
rotas que devolvem um fornecedor** — `GET`, `POST` e `PUT` — para não
acrescentar uma quarta inconsistência. O `DELETE` responde `{ ok: true }`
(ver 5.3).

`insumosCount` conta insumos cujo `fornecedorPadraoId` aponta para o fornecedor —
a preferência, que é o número que muda quando você edita e o que o gestor
gerencia.

**No `POST` e no `PUT`, `insumosCount` também vem**, calculado na mesma
transação: `0` para um fornecedor recém-criado, o valor real depois de editar.
Devolver a forma completa deixa o cliente atualizar a lista em cache sem um
`GET` de volta — e uma forma que muda de rota para rota é exatamente a
inconsistência que o §4.6 aponta.

### 5.2 Lista não paginada, filtro e KPIs no cliente

Mesma escolha que `InsumosTab.tsx:75` já fez e documentou: a lista vem inteira do
backend e o filtro roda no cliente, evitando uma ida ao servidor por clique.

Os quatro KPIs (Total, Ativos, Inativos, Pendentes) saem de um `useMemo` sobre a
lista **completa**, não sobre a filtrada — mesma armadilha que `InsumosTab.tsx:82`
já evita, onde contar sobre a lista filtrada faria toda aba não-ativa mostrar
zero.

Volume de fornecedores de um restaurante é dezenas, não milhares. Se um dia
passar, paginação entra como mudança isolada de uma rota.

### 5.3 `DELETE` — o que acontece com histórico

```
Sem lote apontando para ele  → 200 { ok: true }, linha removida
Com lote apontando para ele  → 409 { error, insumosCount, lotesCount }
```

**`200` com corpo, não `204`.** O helper `requisitar` do frontend
(`estoqueApi.ts:41-59`) chama `resposta.json()` em toda resposta ok,
incondicionalmente — um `204` sem corpo estouraria ali. As alternativas seriam
um segundo helper ou um caso especial dentro do `requisitar` que todas as outras
chamadas pagariam. `200 { ok: true }` é a resposta mais barata que mantém um
único caminho de leitura, e `registrarEntrada` já devolve `{ ok: true }` no mesmo
formato.

O 409 nomeia quantos lotes bloqueiam e instrui a inativar. A checagem é explícita
no controller, **não** um `catch` do erro de FK: o `RESTRICT` é a rede de
segurança do banco, e a mensagem útil é responsabilidade da aplicação.

### 5.4 `POST /estoque/entrada` ganha `fornecedorId`

Opcional. Validado como pertencente ao tenant (um id de outro tenant → 400, não
403: é dado inválido no corpo, não falta de acesso). Gravado no `StockLote` que a
entrada já cria.

É o **único ponto do sistema onde o fato entra**. Nenhuma outra rota escreve
`StockLote.fornecedorId`, e nenhuma o atualiza depois.

### 5.5 Validação no backend

A validação do formulário (6.3) é conveniência de UX; a do backend é a que vale,
porque a API é alcançável sem passar pela tela.

| Campo | Regra no backend |
|---|---|
| `nome`, `pessoaContato`, `email`, `telefone` | presentes e não vazios após `trim` |
| `tipo` | presente e pertencente à lista de 4.4 |
| `categoria` | se presente, texto normalizado — sem lista fechada (ver 4.4) |
| `email` | formato de e-mail |
| `uf` | se presente, exatamente 2 letras, normalizado para maiúsculas |
| `status` | pertencente ao enum `StatusFornecedor` |
| `fornecedorDesde` | se presente, data válida — **não** `Invalid Date` |
| `codigo`, `cnpj` | normalizados por 4.3 antes de qualquer checagem |

`fornecedorDesde` está na lista por causa do §4.8: `desde`/`ate` sem validação em
`movimentoController.ts:406-408` viram `Invalid Date` e estouram 500. Mesma
classe de campo, mesmo cuidado.

`cnpj` **sem** validação de dígito verificador, coerente com 6.3.

### 5.6 Erros

**Id de path malformado → 400, sempre, neste controller.** O §4.3 registra que
hoje o mesmo erro deriva em 400 (`fichaTecnicaController.ts:27`), 404
(`movimentoController.ts:60`) e 500 (`insumoController.ts:128`). Esta spec não
unifica os três — está fora de escopo — mas também não acrescenta uma quarta
variação.

Colisão de unique (`nome`, `codigo` ou `cnpj` repetido no tenant) → 409 nomeando
qual campo colidiu.

### 5.7 Frontend: `estoqueApi`

Cinco funções novas em `src/lib/estoqueApi.ts`, na forma que o arquivo já usa
(`token`, `slug`, corpo tipado): `listarFornecedores`, `criarFornecedor`,
`atualizarFornecedor`, `excluirFornecedor` e `listarCategorias` (esta última para
o campo Categoria do formulário — ver 6.3). `registrarEntrada` ganha
`fornecedorId?: number | null` no corpo.

---

## 6. P1 — Telas

### 6.1 Rotas: página, não diálogo

O formulário do Figma tem 14 campos em 3 seções e o artboard é 1920×**1435** —
mais alto que a viewport. Não cabe num diálogo, ao contrário do
`InsumoFormDialog`.

```
/estoque/fornecedores          FornecedoresPage     lista + KPIs
/estoque/fornecedores/novo     FornecedorFormPage   criar
/estoque/fornecedores/:id      FornecedorFormPage   editar
```

As três entram como filhas de `LayoutComTenant` em `App.tsx:78`, junto das quatro
que já existem — herdando a guarda de estabelecimento sem código novo.

`AdminSidebar.tsx:88-91` ganha uma linha:
`{ title: 'Fornecedores', url: '/estoque/fornecedores' }`. O
`prefixos: ['/estoque']` de `AdminSidebar.tsx:86` já mantém o grupo aberto em
qualquer rota filha — nada na lógica de abertura muda.

### 6.2 Lista

Estrutura do Figma (`14:772`), visual do app:

- **Faixa de 4 KPIs** — rótulo pequeno, número grande, ícone em círculo à direita.
- **Cabeçalho** "Lista de fornecedores" + busca + botão "Adicionar fornecedor".
- **Tabela:** EMPRESA (nome + `ID: FOR-001` em linha secundária), CONTATO,
  E-MAIL, TELEFONE, **INSUMOS**, STATUS, AÇÕES.
- **Badge de status** em três cores: Ativo, Inativo, Pendente.

**Terminologia:** a coluna que o Figma chama `PRODUTOS` vira **`INSUMOS`**. O
domínio deste app é insumo, e as telas já falam na linguagem do gestor
("Fabricamos", "Consumo", "Revenda" — `Estoque.ts:22`). Importar "produto" do
Figma criaria duas palavras para a mesma coisa dentro da mesma seção.

**A lixeira do Figma não vira exclusão.** O menu de ações mostra a ação que cabe
naquela linha: fornecedor sem lote pode ser **excluído**; com lote, só
**inativado**. A tela não oferece um botão que o banco vai recusar.

**Espaçamento padrão shadcn.** Tela nova; não herda a densidade de Insumos, que é
exceção deliberada e documentada.

### 6.3 Formulário

Três `fieldset` na ordem do Figma: Informações Básicas, Informações de Contato,
Informações Adicionais. `react-hook-form` + `zod`, que o projeto já usa.

Validação: `nome`, `pessoaContato`, `email`, `telefone` e `tipo` obrigatórios;
`email` com formato; `uf` com 2 letras; `cnpj` com máscara mas **sem** validação
de dígito verificador (fornecedor estrangeiro ou MEI sem CNPJ é caso real, e o
campo é opcional).

`categoria` é um select alimentado pelas `Category` do tenant, que cai para
campo de texto quando o tenant não tem nenhuma cadastrada (ver 4.4). As
categorias vêm por uma função nova no `estoqueApi`, não por `useApi.getCategories`
— aquela tem `catch { return [] }` e transformaria um 401 em "nenhuma categoria",
que é a mesma razão já documentada em `estoqueApi.ts` para `listarProdutos`.

### 6.4 Arquivos novos

| Arquivo | Papel |
|---|---|
| `pages/estoque/FornecedoresPage.tsx` | Lista, KPIs, busca |
| `pages/estoque/FornecedorFormPage.tsx` | Casca das 3 seções + salvar |
| `components/estoque/fornecedores/TabelaDeFornecedores.tsx` | Tabela |
| `components/estoque/fornecedores/FornecedorForm.tsx` | Os 3 fieldsets |
| `components/estoque/CardsDeKpi.tsx` | Faixa de KPI — **P2 e P4 reaproveitam** |
| `types/Fornecedor.ts` | Tipos, rótulos de status, listas de tipo |

`CardsDeKpi` nasce genérico de propósito: a tela Estoque de P2 tem os mesmos
quatro cards com outros números, e P4 também. Nascer acoplado a fornecedores
custaria uma extração depois.

### 6.5 `EntradaDialog`

Ganha um select de fornecedor, pré-preenchido com o `fornecedorPadrao` do insumo
e editável. Opcional — entrada sem fornecedor continua válida, senão toda entrada
passaria a exigir cadastro prévio.

---

## 7. Testes

TDD. A ordem abaixo é a ordem de escrita, e o peso está onde o §5 das pendências
mostra que dói: *"três testes dirigindo `createOrder` e `updateOrderStatus` pelas
assinaturas reais teriam pego quatro dos itens da seção 3"*. Testes de endpoint
contra banco semeado, **não** reimplementando o pipeline inline.

1. **Cross-tenant → 403.** JWT do tenant A batendo em rota de estoque do tenant
   B, numa leitura e numa escrita. É o teste que justifica P0 inteiro; sem ele o
   middleware é afirmação, não fato.
2. **`userTenantId` chega ao razão.** Entrada autenticada grava
   `StockMovement.userTenantId` preenchido. Hoje é sempre `null`.
3. **`userTenantId` fica null na venda.** O caminho do pedido não inventa um
   operador. Fixa o comportamento da seção 3.4 como intencional.
4. **`DELETE` de fornecedor com lote → 409**, e o lote continua apontando para
   ele depois da tentativa. Garante que o `RESTRICT` está no banco, não só no
   schema.
5. **`DELETE` de fornecedor sem lote → 200 `{ ok: true }`** e a linha sai do banco.
6. **Entrada com `fornecedorId` grava no lote**, e um `fornecedorId` de outro
   tenant → 400.
7. **CNPJ e código vazios não colidem.** Dois fornecedores sem CNPJ convivem —
   o teste que prova que a normalização da seção 4.3 funciona.
8. **Trocar `fornecedorPadrao` não altera lote nenhum.** É a afirmação central da
   decisão 1.2.3; sem teste, uma "otimização" futura pode derrubá-la.

Frontend: teste de unidade para o cálculo dos KPIs sobre lista completa versus
filtrada, seguindo `SaldoCell.test.ts` e `calcularConsumo.test.ts`.

---

## 8. Sequência de implementação

1. P0 inteiro: middleware, `ExtendedRequest`, 15 rotas, os 4 call sites, testes 1-3.
2. Migration da seção 4, pelo caminho da 4.5.
3. `fornecedorController` + 4 rotas + testes 4, 5, 7.
4. `POST /estoque/entrada` com `fornecedorId` + testes 6 e 8.
5. `estoqueApi` + tipos + `CardsDeKpi`.
6. Lista.
7. Formulário.
8. `EntradaDialog` + sidebar + rotas.

P0 é mergeável sozinho, ao fim do passo 1. Os passos 2-4 são mergeáveis sem
nenhuma tela, com a API testada.

---

## 9. Conflitos entre o Figma e o que já existe

Registrados porque cada um foi uma decisão, não um esquecimento.

| Elemento do Figma | Conflito | Resolução |
|---|---|---|
| Lixeira por linha em Fornecedores | `ON DELETE RESTRICT` proíbe excluir fornecedor com lote | Excluir só sem histórico; com histórico, inativar (6.2) |
| Lixeira por linha em Movimentações | O trigger `stock_movement_append_only` bloqueia DELETE | Fora desta spec; em P3 vira estorno por contra-movimento ou sai da tela |
| Coluna `PRODUTO` / `PRODUTOS` | O domínio aqui é insumo | Renomeado para `INSUMO` / `INSUMOS` (6.2) |
| Densidade arejada (~50px por linha) | `InsumosTab.tsx:20-42`: densidade é decisão do usuário, já reafirmada | Insumos intocada; telas novas em shadcn padrão |
| Paleta laranja/navy | O app é roxo | Estrutura do Figma, tokens do app |
| Toggle "Ativar Controle de Lotes" | Lotes são estruturais: `StockLote`, `ordenarFefo.ts`, migration `estoque_lote` | Não existe como toggle; fora de P4 |
| Toggle "Permitir Estoque Negativo" | Já há tratamento próprio: lote virtual, `semOrigem`, índice parcial | Reavaliado em P4, não como toggle simples |
| Upload de Documentos no formulário | `multer` + storage + ciclo de vida de arquivo, e nada em estoque lê esses documentos | Cortado do escopo |
| Telas Produto / Produto Importar | `/products` já existe; importação foi cortada pelo usuário | Fora de escopo |
| Perfil, Licença, Backup, Fuso Horário | Fora de estoque; parte vive em `/establishment` | Fora de escopo |

---

## 10. Riscos aceitos

**§1.1 — o artefato publicado não contém a feature.** `vercel.json` serve
`./dist/server.js` e `vercel-build` não roda `tsc`. Hoje, merge + deploy cria
tabelas e trigger em produção servindo código antigo: a feature vai ao ar morta.

Isto **não** está no escopo desta spec, e é o risco mais alto que ela carrega:
P0 pode ser implementado, testado, mergeado e **não estar valendo em produção**.
Uma guarda de segurança que não está no ar é pior que nenhuma, porque parece
resolvida.

Recomendação: resolver §1.1 antes de mergear P0. É uma decisão de deploy
(mover `tsc` para o `vercel-build`, ou buildar e commitar `dist/`), com prós e
contras já tabulados no documento de pendências, e é do usuário.

**Duas branches não mergeadas com working tree sujo.** `feat/estoque-ficha-tecnica`
no backend (4 arquivos modificados, `dist/` não rastreado) e
`feat/estoque-frontend` no frontend (~10 modificados). Este trabalho empilha em
cima das duas. Quanto mais tempo passa, maior o merge.

**`Category` como fonte de `categoria` do fornecedor.** Se o tenant renomear uma
categoria, os fornecedores que guardaram o nome antigo ficam desatualizados —
`categoria` é String copiada, não FK. É aceito de propósito: FK criaria um
acoplamento entre fornecedor e o catálogo de produtos que nenhuma tela pede.

---

## 11. Rastreabilidade

- **Figma:** `YpaVVZU5E30u6oz2PjtwJ8` — "Estocaê — Controle de Estoque Inteligente"
  - Fornecedores lista: `14:772`
  - Fornecedores formulário: `110:755`
  - Estoque: `10:153` · Movimentações: `60:4342` · Sistema: `100:125`
- **Pendências que esta spec resolve:** §2.2 (integral), §3.8 (parcial — ver 3.4),
  §4.5 (parcial — `normalizarCodigo` extraído)
- **Pendências cujo padrão esta spec evita repetir:** §4.3 (id malformado),
  §4.6 (resposta crua), §4.8 (data sem validação)
- **Pendências que esta spec nomeia e não resolve:** §1.1, §2.1, §2.3, §3.9
- **Documento de pendências:** `docs/superpowers/2026-08-25-estoque-pendencias.md`
- **Spec do estoque original:** `docs/superpowers/specs/2026-08-25-estoque-ficha-tecnica-design.md`
- **Spec do lote:** `docs/superpowers/specs/2026-08-26-estoque-lote-design.md`
- **Specs seguintes:** P2, P3 e P4 recebem specs próprias
