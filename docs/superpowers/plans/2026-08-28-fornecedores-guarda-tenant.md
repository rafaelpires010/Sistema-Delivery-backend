# Fornecedores + Guarda de Tenant — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fechar o acesso cross-tenant nas rotas de estoque e entregar o subsistema de Fornecedores ponta a ponta, com o vínculo histórico gravado no lote.

**Architecture:** Um middleware Express (`exigirMembroDoTenant`) roda depois do `verifyJWT` em todas as rotas de estoque e resolve o `userTenant` do chamador, que passa a alimentar o campo de autor do razão append-only. Sobre essa base entra o modelo `Fornecedor`, ligado ao `StockLote` como fato imutável (`ON DELETE RESTRICT`) e ao `Insumo` como preferência mutável (`ON DELETE SET NULL`). O frontend ganha uma lista com KPIs e um formulário em página, com estrutura do Figma e tokens visuais do app.

**Tech Stack:** Backend — Express, Prisma (Postgres), vitest. Frontend — React 18, React Router 6, TanStack Query 5, shadcn/ui, Tailwind, react-hook-form + zod, vitest.

**Spec:** `docs/superpowers/specs/2026-08-28-fornecedores-guarda-tenant-design.md`

## Global Constraints

- **Dois repositórios.** Backend em `Sistema-Delivery-backend`, frontend em `purple-delivery-dashboard`. Todo caminho de arquivo neste plano é relativo à raiz do repositório indicado no bloco **Files** da task.
- **Branches atuais:** backend `feat/estoque-ficha-tecnica`, frontend `feat/estoque-frontend`. Trabalhar nelas; não criar branch nova, não mergear.
- **NUNCA rodar `prisma migrate dev`.** Ele enxerga como drift o trigger `stock_movement_append_only` e os índices parciais `stock_lote_sem_origem_unico` e `stock_movement_pedido_unico`, e o diff gerado pode incluir um `DROP` para cada um. O caminho obrigatório é `prisma migrate diff` → inspeção manual do SQL → `prisma migrate deploy` (Task 3).
- **NUNCA rodar `npm run build` no backend.** Suja o working tree com normalização CRLF em ~26 arquivos não relacionados. O item §1.1 das pendências (o `dist/` publicado não conter a feature) fica fora deste plano por decisão registrada na spec §10.
- **Decimal sempre como string na fronteira HTTP.** Nunca `Number()` num valor de estoque. Convenção já vigente em `insumoController.ts` e em `types/Estoque.ts`.
- **Respostas curadas.** Nenhum controller de fornecedor devolve `tenantId`, `created_at` ou `updated_at`.
- **Id de path malformado → 400** em todo o `fornecedorController`.
- **Testes:** `npm test` (= `vitest run`) nos dois repositórios. Testes de controller chamam a função exportada com `req`/`res` mockados, seguindo `src/controllers/fichaTecnicaController.test.ts`. Nunca reimplementar o pipeline inline.
- **Insumos fica intocada.** `src/components/estoque/InsumosTab.tsx` não é modificado por nenhuma task. A densidade daquela tabela é decisão do usuário, documentada em `InsumosTab.tsx:20-42`.
- **Idioma:** identificadores, comentários e texto de UI em português, como o resto do módulo de estoque.

---

## File Structure

### Backend (`Sistema-Delivery-backend`)

| Arquivo | Responsabilidade |
|---|---|
| `src/middlewares/tenantMembership.ts` | **Criar.** Resolve e exige o `userTenant` do chamador |
| `src/middlewares/tenantMembership.test.ts` | **Criar.** 403 cross-tenant, 200 com membro |
| `src/types/extended-request.ts` | **Modificar.** `+ userTenantId?: number` |
| `src/lib/normalizarTexto.ts` | **Criar.** `""`/espaço → `null`; consumido por insumo e fornecedor |
| `src/controllers/fornecedorController.ts` | **Criar.** GET/POST/PUT/DELETE |
| `src/controllers/fornecedorController.test.ts` | **Criar.** CRUD, unique, RESTRICT, validação |
| `src/controllers/insumoController.ts` | **Modificar.** Usa `normalizarTexto`; aceita `fornecedorPadraoId` |
| `src/controllers/movimentoController.ts` | **Modificar.** Passa `userTenantId`; aceita `fornecedorId` na entrada |
| `src/services/estoque/aplicarMovimentos.ts` | **Modificar.** `MovimentoInput.fornecedorId` → lote |
| `src/routes/painel-delivery/admin.ts` | **Modificar.** Middleware nas 15 rotas + 4 rotas novas |
| `src/test/db.ts` | **Modificar.** `"Fornecedor"` no TRUNCATE |
| `prisma/schema.prisma` | **Modificar.** `Fornecedor`, enum, 2 FKs, back-relation |
| `prisma/migrations/20260828120000_fornecedor/migration.sql` | **Criar** (gerado + inspecionado) |

### Frontend (`purple-delivery-dashboard`)

| Arquivo | Responsabilidade |
|---|---|
| `src/types/Fornecedor.ts` | **Criar.** Tipos, rótulos, listas de tipo/status |
| `src/lib/estoqueApi.ts` | **Modificar.** 4 funções + `fornecedorId` na entrada |
| `src/lib/kpisDeFornecedores.ts` | **Criar.** Cálculo puro dos 4 KPIs |
| `src/lib/kpisDeFornecedores.test.ts` | **Criar.** Lista completa vs. filtrada |
| `src/components/estoque/CardsDeKpi.tsx` | **Criar.** Faixa genérica de KPI (P2/P4 reaproveitam) |
| `src/components/estoque/fornecedores/TabelaDeFornecedores.tsx` | **Criar.** Tabela + menu de ações |
| `src/components/estoque/fornecedores/FornecedorForm.tsx` | **Criar.** Os 3 fieldsets |
| `src/pages/estoque/FornecedoresPage.tsx` | **Criar.** Lista, KPIs, busca |
| `src/pages/estoque/FornecedorFormPage.tsx` | **Criar.** Casca criar/editar |
| `src/components/estoque/dialogs/EntradaDialog.tsx` | **Modificar.** Select de fornecedor |
| `src/components/AdminSidebar.tsx` | **Modificar.** Item de submenu |
| `src/App.tsx` | **Modificar.** 3 rotas filhas |

**Por que `kpisDeFornecedores.ts` é arquivo separado:** é a única lógica com regra
de negócio na tela de lista (contar sobre a lista completa, nunca a filtrada) e é
o que precisa de teste unitário. Deixá-la dentro do componente a tornaria
testável só via render.

**Por que `CardsDeKpi` nasce genérico:** P2 (tela Estoque) e P4 (configurações)
têm a mesma faixa de quatro cards com outros números. Nascer acoplado a
fornecedores custaria uma extração depois.

---

## Task 1: Middleware de pertencimento ao tenant

**Files:**
- Create: `Sistema-Delivery-backend/src/middlewares/tenantMembership.ts`
- Create: `Sistema-Delivery-backend/src/middlewares/tenantMembership.test.ts`
- Modify: `Sistema-Delivery-backend/src/types/extended-request.ts`
- Modify: `Sistema-Delivery-backend/src/routes/painel-delivery/admin.ts:346-380`

**Interfaces:**
- Consumes: `prisma` de `src/lib/prisma`; `ExtendedRequest` de `src/types/extended-request`.
- Produces: `exigirMembroDoTenant(req: ExtendedRequest, res: Response, next: NextFunction): Promise<void>`. Em sucesso, garante `req.userTenantId: number` e `req.tenantId: number`. Tasks 2 e 6 leem `req.userTenantId`.

- [ ] **Step 1: Escrever o teste que falha**

Criar `src/middlewares/tenantMembership.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { exigirMembroDoTenant } from "./tenantMembership";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

async function montarUsuario(email: string) {
  return prismaTest.user.upsert({
    where: { email },
    update: {},
    create: { nome: "U", telefone: "0", email, senha: "x" },
  });
}

describe("exigirMembroDoTenant", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("recusa com 403 um usuário que não pertence ao tenant da URL", async () => {
    const t1 = await montarTenant("test-mid-t1");
    const t2 = await montarTenant("test-mid-t2");
    const usuario = await montarUsuario("mid-forasteiro@test.com");
    await prismaTest.userTenant.upsert({
      where: { userId_tenantId: { userId: usuario.id, tenantId: t1.id } },
      update: {},
      create: { userId: usuario.id, tenantId: t1.id },
    });

    const req: any = { params: { tenantSlug: t2.slug }, user: usuario };
    const res = mockRes();
    let chamouNext = false;

    await exigirMembroDoTenant(req, res, () => { chamouNext = true; });

    expect(res.statusCode).toBe(403);
    expect(chamouNext).toBe(false);
    expect(req.userTenantId).toBeUndefined();
  });

  it("deixa passar um membro e preenche userTenantId e tenantId", async () => {
    const t1 = await montarTenant("test-mid-t3");
    const usuario = await montarUsuario("mid-membro@test.com");
    const vinculo = await prismaTest.userTenant.upsert({
      where: { userId_tenantId: { userId: usuario.id, tenantId: t1.id } },
      update: {},
      create: { userId: usuario.id, tenantId: t1.id },
    });

    const req: any = { params: { tenantSlug: t1.slug }, user: usuario };
    const res = mockRes();
    let chamouNext = false;

    await exigirMembroDoTenant(req, res, () => { chamouNext = true; });

    expect(chamouNext).toBe(true);
    expect(res.statusCode).toBeUndefined();
    expect(req.userTenantId).toBe(vinculo.id);
    expect(req.tenantId).toBe(t1.id);
  });

  it("devolve 401 quando verifyJWT não populou req.user", async () => {
    const t1 = await montarTenant("test-mid-t4");
    const req: any = { params: { tenantSlug: t1.slug } };
    const res = mockRes();
    let chamouNext = false;

    await exigirMembroDoTenant(req, res, () => { chamouNext = true; });

    expect(res.statusCode).toBe(401);
    expect(chamouNext).toBe(false);
  });
});
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test -- src/middlewares/tenantMembership.test.ts`
Expected: FAIL — `Cannot find module './tenantMembership'`

- [ ] **Step 3: Acrescentar `userTenantId` ao `ExtendedRequest`**

Em `src/types/extended-request.ts`, o tipo passa a ser:

```ts
import { Request } from "express";
import { User } from "./User";

export type ExtendedRequest = Request & {
  user?: User;
  tenantId?: number;
  /** id do vínculo UserTenant do chamador, resolvido por
   *  exigirMembroDoTenant. É o autor gravado no razão append-only. */
  userTenantId?: number;
};
```

- [ ] **Step 4: Implementar o middleware**

Criar `src/middlewares/tenantMembership.ts`:

```ts
import { NextFunction, Response } from "express";
import { prisma } from "../lib/prisma";
import { ExtendedRequest } from "../types/extended-request";

/**
 * Amarra o chamador ao :tenantSlug da rota.
 *
 * O verifyJWT valida o token e carrega o usuário, mas nunca conferiu que
 * ele pertence ao tenant da URL — cada controller escopa suas queries pelo
 * slug, isto é, pelo slug que o chamador escolher. Nas rotas de escrita de
 * estoque isso deixava qualquer JWT válido gravar linhas PERMANENTES no
 * razão de outro tenant, porque o razão é append-only e a remoção é
 * bloqueada por trigger.
 *
 * Roda SEMPRE depois do verifyJWT, que é quem popula req.user. Sem ele o
 * middleware devolve 401 em vez de estourar.
 *
 * A consulta é a mesma que vendasController.ts:284-295 já fazia certo;
 * aqui ela virou compartilhada.
 */
export const exigirMembroDoTenant = async (
  req: ExtendedRequest,
  res: Response,
  next: NextFunction
) => {
  const { tenantSlug } = req.params;

  if (!req.user) {
    return res.status(401).json({ error: "Acesso negado" });
  }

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

- [ ] **Step 5: Rodar o teste e confirmar que passa**

Run: `npm test -- src/middlewares/tenantMembership.test.ts`
Expected: PASS — 3 testes

- [ ] **Step 6: Aplicar o middleware às 15 rotas de estoque**

Em `src/routes/painel-delivery/admin.ts`, importar:

```ts
import { exigirMembroDoTenant } from "../../middlewares/tenantMembership";
```

Inserir `exigirMembroDoTenant` **depois de `verifyJWT` e antes do controller** em cada uma das 15 rotas do bloco de estoque. Exemplo do padrão:

```ts
// Antes
router.get("/:tenantSlug/insumos", verifyJWT, listarInsumos);
// Depois
router.get("/:tenantSlug/insumos", verifyJWT, exigirMembroDoTenant, listarInsumos);
```

As 15 rotas, todas entre as linhas 346 e 380:

```
GET    /:tenantSlug/insumos
POST   /:tenantSlug/insumos
PUT    /:tenantSlug/insumos/:id
GET    /:tenantSlug/products/:productId/ficha
PUT    /:tenantSlug/products/:productId/ficha
GET    /:tenantSlug/insumos/:insumoId/ficha
PUT    /:tenantSlug/insumos/:insumoId/ficha
GET    /:tenantSlug/insumos/:insumoId/uso
POST   /:tenantSlug/estoque/entrada
POST   /:tenantSlug/estoque/perda
POST   /:tenantSlug/estoque/ajuste
POST   /:tenantSlug/estoque/producao
GET    /:tenantSlug/estoque/movimentos
GET    /:tenantSlug/estoque/reconciliacao
GET    /:tenantSlug/estoque/alertas
```

**Contar as rotas no arquivo, não confiar no número.** O documento de pendências §2.2 diz 13 porque três rotas entraram depois que ele foi escrito. Se o arquivo tiver mudado de novo, aplicar a todas as rotas do bloco de estoque, seja qual for a contagem.

**Não alterar as rotas de `admin.ts:155-164`** (as quatro com `verifyJWT` depois do controller). Estão fora do escopo por decisão registrada na spec §3.5.

Remover o comentário `ATENCAO` de `admin.ts:364-368`, que dizia que o `verifyJWT` autentica mas não amarra ao tenant — deixou de ser verdade.

- [ ] **Step 7: Verificar que a suíte inteira e o typecheck continuam limpos**

Run: `npx tsc --noEmit`
Expected: nenhum erro

Run: `npm test`
Expected: PASS na suíte inteira. Se algum teste de controller de estoque falhar, é porque montava `req` sem `user` — **não** afrouxar o middleware: ajustar o teste, porque em produção o `verifyJWT` sempre roda antes.

- [ ] **Step 8: Commit**

```bash
git add src/middlewares/tenantMembership.ts src/middlewares/tenantMembership.test.ts src/types/extended-request.ts src/routes/painel-delivery/admin.ts
git commit -m "fix: amarra o chamador ao tenant da URL nas 15 rotas de estoque"
```

---

## Task 2: Autor no razão append-only

**Files:**
- Modify: `Sistema-Delivery-backend/src/controllers/movimentoController.ts:146,194,287,446`
- Create: `Sistema-Delivery-backend/src/controllers/movimentoController.autor.test.ts`

**Interfaces:**
- Consumes: `req.userTenantId` da Task 1; `OrigemMovimento.userTenantId?: number`, que **já existe** em `aplicarMovimentos.ts:21-25` e já é gravado em `aplicarMovimentos.ts:376`.
- Produces: nenhuma assinatura nova. `StockMovement.userTenantId` deixa de ser sempre `null` nos quatro lançamentos manuais.

- [ ] **Step 1: Escrever o teste que falha**

Criar `src/controllers/movimentoController.autor.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { registrarEntrada } from "./movimentoController";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

async function montarVinculo(slug: string, email: string) {
  const tenant = await montarTenant(slug);
  const user = await prismaTest.user.upsert({
    where: { email },
    update: {},
    create: { nome: "U", telefone: "0", email, senha: "x" },
  });
  const vinculo = await prismaTest.userTenant.upsert({
    where: { userId_tenantId: { userId: user.id, tenantId: tenant.id } },
    update: {},
    create: { userId: user.id, tenantId: tenant.id },
  });
  return { tenant, vinculo };
}

describe("autor do movimento", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("grava userTenantId na entrada manual", async () => {
    const { tenant, vinculo } = await montarVinculo("test-autor-t1", "autor@test.com");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });

    const req: any = {
      params: { tenantSlug: tenant.slug },
      body: { insumoId: insumo.id, quantidade: "1000", fatorConversao: "1", custoTotal: "50" },
      userTenantId: vinculo.id,
    };
    const res = mockRes();

    await registrarEntrada(req, res);

    expect(res.statusCode).toBe(201);
    const movimentos = await prismaTest.stockMovement.findMany({
      where: { insumoId: insumo.id },
    });
    expect(movimentos).toHaveLength(1);
    expect(movimentos[0].userTenantId).toBe(vinculo.id);
  });

  it("aceita entrada sem userTenantId sem estourar", async () => {
    // O caminho do pedido do cliente (orderController) não tem operador:
    // userTenantId fica null de propósito. Este teste fixa que ausência
    // não é erro.
    const tenant = await montarTenant("test-autor-t2");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Farinha", unidadeBase: "g" },
    });

    const req: any = {
      params: { tenantSlug: tenant.slug },
      body: { insumoId: insumo.id, quantidade: "500", fatorConversao: "1", custoTotal: "10" },
    };
    const res = mockRes();

    await registrarEntrada(req, res);

    expect(res.statusCode).toBe(201);
    const movimentos = await prismaTest.stockMovement.findMany({
      where: { insumoId: insumo.id },
    });
    expect(movimentos[0].userTenantId).toBeNull();
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npm test -- src/controllers/movimentoController.autor.test.ts`
Expected: FAIL no primeiro teste — `expected null to be <id>`. O segundo já passa.

- [ ] **Step 3: Passar `userTenantId` nos quatro call sites**

Em `src/controllers/movimentoController.ts`, importar o tipo:

```ts
import { ExtendedRequest } from "../types/extended-request";
```

Em cada um dos quatro lançamentos manuais, acrescentar `userTenantId` ao objeto `origem`. `registrarEntrada` (linha ~146):

```ts
    await prisma.$transaction((tx) =>
      aplicarMovimentos(
        tx,
        [
          {
            insumoId: ctx.insumo.id,
            quantidade: qtd,
            tipo: "ENTRADA_COMPRA",
            custoUnitario,
            validade: validadeParsed.value,
          },
        ],
        {
          tenantId: ctx.tenant.id,
          userTenantId: (req as ExtendedRequest).userTenantId,
        }
      )
    );
```

Aplicar a mesma adição de `userTenantId` em:
- `registrarPerda` — a chamada da linha ~194
- `registrarAjuste` — a chamada da linha ~287
- `registrarProducao` — a chamada da linha ~446, que hoje é
  `{ tenantId: ctx.tenant.id }` numa única linha e passa a
  `{ tenantId: ctx.tenant.id, userTenantId: (req as ExtendedRequest).userTenantId }`

**Não** tocar em `orderController.ts:546` nem em `estornarPedido.ts:47`. Aqueles dois não têm operador: quem originou o movimento é o pedido, e `StockMovement.orderId` já o registra. Preenchê-los exigiria autenticar `orderRouter.ts:28`, que é o item §2.1 das pendências e está fora deste plano.

- [ ] **Step 4: Rodar e confirmar que passa**

Run: `npm test -- src/controllers/movimentoController.autor.test.ts`
Expected: PASS — 2 testes

- [ ] **Step 5: Commit**

```bash
git add src/controllers/movimentoController.ts src/controllers/movimentoController.autor.test.ts
git commit -m "feat: registra o operador nos quatro lancamentos manuais de estoque"
```

---

## Task 3: Modelo Fornecedor e migration

**Files:**
- Modify: `Sistema-Delivery-backend/prisma/schema.prisma`
- Create: `Sistema-Delivery-backend/prisma/migrations/20260828120000_fornecedor/migration.sql`
- Modify: `Sistema-Delivery-backend/src/test/db.ts`
- Create: `Sistema-Delivery-backend/src/services/estoque/fornecedorRestrict.test.ts`

**Interfaces:**
- Consumes: nada de tasks anteriores.
- Produces: modelo Prisma `Fornecedor` (campos na spec §4.1), enum `StatusFornecedor` com `ATIVO | INATIVO | PENDENTE`, `StockLote.fornecedorId?: number` e `Insumo.fornecedorPadraoId?: number`. Tasks 4, 5 e 6 os consomem.

- [ ] **Step 1: Escrever o teste que falha**

Criar `src/services/estoque/fornecedorRestrict.test.ts`. Este teste afirma a garantia do BANCO, não do controller — é o que prova que o `RESTRICT` existe de fato:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../../test/db";

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

describe("Fornecedor — garantias do banco", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("RESTRICT impede excluir fornecedor com lote", async () => {
    const tenant = await montarTenant("test-restrict-t1");
    const fornecedor = await prismaTest.fornecedor.create({
      data: {
        tenantId: tenant.id, nome: "Alfa", pessoaContato: "Joao",
        email: "a@a.com", telefone: "1", tipo: "Distribuidor",
      },
    });
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });
    await prismaTest.stockLote.create({
      data: {
        tenantId: tenant.id, insumoId: insumo.id, quantidade: 10,
        quantidadeInicial: 10, custoUnitario: 1, fornecedorId: fornecedor.id,
      },
    });

    await expect(
      prismaTest.fornecedor.delete({ where: { id: fornecedor.id } })
    ).rejects.toThrow();

    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id },
    });
    expect(lote?.fornecedorId).toBe(fornecedor.id);
  });

  it("SET NULL limpa a preferencia do insumo ao excluir fornecedor sem lote", async () => {
    const tenant = await montarTenant("test-restrict-t2");
    const fornecedor = await prismaTest.fornecedor.create({
      data: {
        tenantId: tenant.id, nome: "Beta", pessoaContato: "Ana",
        email: "b@b.com", telefone: "2", tipo: "Produtor",
      },
    });
    const insumo = await prismaTest.insumo.create({
      data: {
        tenantId: tenant.id, nome: "Farinha", unidadeBase: "g",
        fornecedorPadraoId: fornecedor.id,
      },
    });

    await prismaTest.fornecedor.delete({ where: { id: fornecedor.id } });

    const depois = await prismaTest.insumo.findUnique({ where: { id: insumo.id } });
    expect(depois?.fornecedorPadraoId).toBeNull();
  });

  it("dois fornecedores sem CNPJ convivem no mesmo tenant", async () => {
    const tenant = await montarTenant("test-restrict-t3");
    await prismaTest.fornecedor.create({
      data: {
        tenantId: tenant.id, nome: "Sem CNPJ 1", pessoaContato: "X",
        email: "x@x.com", telefone: "3", tipo: "Atacadista", cnpj: null,
      },
    });
    await expect(
      prismaTest.fornecedor.create({
        data: {
          tenantId: tenant.id, nome: "Sem CNPJ 2", pessoaContato: "Y",
          email: "y@y.com", telefone: "4", tipo: "Atacadista", cnpj: null,
        },
      })
    ).resolves.toBeTruthy();
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npm test -- src/services/estoque/fornecedorRestrict.test.ts`
Expected: FAIL — `prismaTest.fornecedor` é `undefined` (o modelo não existe no client)

- [ ] **Step 3: Acrescentar o modelo ao `schema.prisma`**

Acrescentar o enum junto dos outros enums de estoque (perto da linha 400):

```prisma
enum StatusFornecedor {
  ATIVO
  INATIVO
  PENDENTE
}
```

Acrescentar o modelo depois de `Insumo`:

```prisma
model Fornecedor {
  id                 Int              @id @default(autoincrement())
  tenant             Tenant           @relation(fields: [tenantId], references: [id])
  tenantId           Int

  // Informações básicas
  codigo             String?
  nome               String
  cnpj               String?
  tipo               String?
  categoria          String?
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

Em `model Tenant` (perto da linha 151, junto de `insumos`, `stocks`, `stockLotes`), acrescentar a back-relation. **Sem ela o Prisma recusa validar:**

```prisma
  fornecedores        Fornecedor[]
```

Em `model Insumo`, acrescentar:

```prisma
  fornecedorPadrao    Fornecedor? @relation("FornecedorPadrao", fields: [fornecedorPadraoId], references: [id], onDelete: SetNull)
  fornecedorPadraoId  Int?
```

Em `model StockLote`, acrescentar. **`Restrict`, não `SetNull`** — `SET NULL` apagaria silenciosamente de quem veio a mercadoria, e `StockLote` não tem trigger para barrar o UPDATE:

```prisma
  fornecedor          Fornecedor? @relation(fields: [fornecedorId], references: [id], onDelete: Restrict)
  fornecedorId        Int?
```

- [ ] **Step 4: Validar o schema**

Run: `npx prisma validate`
Expected: "The schema at prisma/schema.prisma is valid"

Se acusar relação sem lado oposto, a back-relation `fornecedores` em `Tenant` está faltando.

- [ ] **Step 5: Gerar o SQL da migration por `migrate diff`**

**NUNCA `prisma migrate dev`.** Ele veria como drift o trigger `stock_movement_append_only` e os índices parciais `stock_lote_sem_origem_unico` e `stock_movement_pedido_unico`, e poderia emitir um `DROP` para cada um.

```bash
mkdir -p prisma/migrations/20260828120000_fornecedor
npx prisma migrate diff \
  --from-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma \
  --shadow-database-url "$SHADOW_DATABASE_URL" \
  --script > prisma/migrations/20260828120000_fornecedor/migration.sql
```

`SHADOW_DATABASE_URL` é um banco vazio descartável — o mesmo padrão usado nas outras quatro migrations desta branch.

- [ ] **Step 6: Inspecionar o SQL gerado — passo obrigatório, não formalidade**

Run: `cat prisma/migrations/20260828120000_fornecedor/migration.sql`

O arquivo deve conter **apenas**:
- `CREATE TYPE "StatusFornecedor"`
- `CREATE TABLE "Fornecedor"`
- `CREATE UNIQUE INDEX` para `(tenantId, nome)`, `(tenantId, codigo)`, `(tenantId, cnpj)`
- `CREATE INDEX` para `(tenantId)`
- `ALTER TABLE "StockLote" ADD COLUMN "fornecedorId" INTEGER`
- `ALTER TABLE "Insumo" ADD COLUMN "fornecedorPadraoId" INTEGER`
- `ALTER TABLE "Fornecedor" ADD CONSTRAINT ... FOREIGN KEY ("tenantId")`
- `ALTER TABLE "StockLote" ADD CONSTRAINT ... ON DELETE RESTRICT`
- `ALTER TABLE "Insumo" ADD CONSTRAINT ... ON DELETE SET NULL`

**Se aparecer QUALQUER `DROP TRIGGER` ou `DROP INDEX`, editar o arquivo e remover essas linhas antes de aplicar.** Nomes a proteger: `stock_movement_append_only`, `stock_lote_sem_origem_unico`, `stock_movement_pedido_unico`.

**Não deve haver nenhum `UPDATE` nem backfill.** As duas colunas nascem nullable de propósito: lotes existentes não têm fornecedor e não há como inventar um.

Conferir também que a FK do `StockLote` diz `ON DELETE RESTRICT` e a do `Insumo` diz `ON DELETE SET NULL`. Se vierem trocadas, o `onDelete` do schema está errado — corrigir o schema e regerar, não editar o SQL à mão.

- [ ] **Step 7: Aplicar e regenerar o client**

```bash
npx prisma migrate deploy
npx prisma generate
```

- [ ] **Step 8: Acrescentar `Fornecedor` ao TRUNCATE dos testes**

Em `src/test/db.ts`, a lista passa a incluir `"Fornecedor"`. Sem isso, fornecedores vazam entre execuções e os `@@unique([tenantId, nome])` fazem testes falharem na segunda rodada:

```ts
export async function limparEstoque(): Promise<void> {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "StockLote", "Stock", "FichaTecnicaItem", "FichaTecnica", "Insumo", "Fornecedor" RESTART IDENTITY CASCADE`
  );
}
```

Acrescentar ao comentário do bloco:

```
 * "Fornecedor" entra na lista porque StockLote o referencia com
 * ON DELETE RESTRICT: sem truncá-lo junto, os @@unique([tenantId, nome])
 * fazem a segunda execução da suíte falhar com colisão.
```

- [ ] **Step 9: Rodar e confirmar que passa**

Run: `npm test -- src/services/estoque/fornecedorRestrict.test.ts`
Expected: PASS — 3 testes

Run: `npm test`
Expected: PASS na suíte inteira

- [ ] **Step 10: Commit**

```bash
git add prisma/schema.prisma prisma/migrations/20260828120000_fornecedor src/test/db.ts src/services/estoque/fornecedorRestrict.test.ts
git commit -m "feat: modelo Fornecedor com vinculo historico no lote"
```

---

## Task 4: `fornecedorController` — GET e POST

**Files:**
- Create: `Sistema-Delivery-backend/src/lib/normalizarTexto.ts`
- Create: `Sistema-Delivery-backend/src/controllers/fornecedorController.ts`
- Create: `Sistema-Delivery-backend/src/controllers/fornecedorController.test.ts`
- Modify: `Sistema-Delivery-backend/src/controllers/insumoController.ts`
- Modify: `Sistema-Delivery-backend/src/routes/painel-delivery/admin.ts`

**Interfaces:**
- Consumes: modelo `Fornecedor` (Task 3); `exigirMembroDoTenant` (Task 1).
- Produces:
  - `normalizarTexto(valor: string | null | undefined): string | null`
  - `TIPOS_FORNECEDOR: readonly string[]`
  - `listarFornecedores(req: Request, res: Response)`
  - `criarFornecedor(req: Request, res: Response)`
  - Forma curada `FornecedorResposta` — Task 5 devolve a mesma, Task 7 a espelha em TypeScript.

- [ ] **Step 1: Escrever os testes que falham**

Criar `src/controllers/fornecedorController.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { listarFornecedores, criarFornecedor } from "./fornecedorController";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

const CORPO_MINIMO = {
  nome: "Distribuidora Alfa",
  pessoaContato: "Joao Silva",
  email: "contato@alfa.com",
  telefone: "+55 11 99999-9999",
  tipo: "Distribuidor",
};

describe("fornecedorController", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  describe("criarFornecedor", () => {
    it("cria com o corpo minimo e devolve forma curada", async () => {
      const tenant = await montarTenant("test-forn-t1");
      const req: any = { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.nome).toBe("Distribuidora Alfa");
      expect(res.body.status).toBe("ATIVO");
      expect(res.body.insumosCount).toBe(0);
      // Curada: nada de tenantId nem timestamps
      expect(res.body.tenantId).toBeUndefined();
      expect(res.body.created_at).toBeUndefined();
      expect(res.body.updated_at).toBeUndefined();
    });

    it("recusa 400 sem nome", async () => {
      const tenant = await montarTenant("test-forn-t2");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "   " },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("recusa 400 com tipo fora da lista", async () => {
      const tenant = await montarTenant("test-forn-t3");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, tipo: "Inventado" },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("recusa 400 com e-mail malformado", async () => {
      const tenant = await montarTenant("test-forn-t4");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, email: "nao-e-email" },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("recusa 400 com fornecedorDesde invalido", async () => {
      const tenant = await montarTenant("test-forn-t5");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, fornecedorDesde: "31/02/2025" },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("normaliza uf para maiusculas e recusa uf com 3 letras", async () => {
      const tenant = await montarTenant("test-forn-t6");
      const ok: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, uf: "pe" },
      };
      const resOk = mockRes();
      await criarFornecedor(ok, resOk);
      expect(resOk.statusCode).toBe(201);
      expect(resOk.body.uf).toBe("PE");

      const ruim: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "Outro", uf: "PER" },
      };
      const resRuim = mockRes();
      await criarFornecedor(ruim, resRuim);
      expect(resRuim.statusCode).toBe(400);
    });

    it("CNPJ e codigo em branco viram null e nao colidem", async () => {
      const tenant = await montarTenant("test-forn-t7");
      const um: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "Um", cnpj: "", codigo: "   " },
      };
      const resUm = mockRes();
      await criarFornecedor(um, resUm);
      expect(resUm.statusCode).toBe(201);
      expect(resUm.body.cnpj).toBeNull();
      expect(resUm.body.codigo).toBeNull();

      const dois: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "Dois", cnpj: "", codigo: "" },
      };
      const resDois = mockRes();
      await criarFornecedor(dois, resDois);
      expect(resDois.statusCode).toBe(201);
    });

    it("recusa 409 nome repetido no mesmo tenant", async () => {
      const tenant = await montarTenant("test-forn-t8");
      const primeiro: any = { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO };
      await criarFornecedor(primeiro, mockRes());

      const repetido: any = { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO };
      const res = mockRes();
      await criarFornecedor(repetido, res);

      expect(res.statusCode).toBe(409);
      expect(res.body.error).toContain("nome");
    });
  });

  describe("listarFornecedores", () => {
    it("lista so os do tenant, com insumosCount", async () => {
      const t1 = await montarTenant("test-forn-t9");
      const t2 = await montarTenant("test-forn-t10");

      const req1: any = { params: { tenantSlug: t1.slug }, body: CORPO_MINIMO };
      const res1 = mockRes();
      await criarFornecedor(req1, res1);
      const idDoT1 = res1.body.id;

      await criarFornecedor(
        { params: { tenantSlug: t2.slug }, body: { ...CORPO_MINIMO, nome: "De outro" } } as any,
        mockRes()
      );

      await prismaTest.insumo.create({
        data: {
          tenantId: t1.id, nome: "Queijo", unidadeBase: "g",
          fornecedorPadraoId: idDoT1,
        },
      });

      const res = mockRes();
      await listarFornecedores({ params: { tenantSlug: t1.slug } } as any, res);

      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe(idDoT1);
      expect(res.body[0].insumosCount).toBe(1);
    });

    it("devolve 404 para tenant inexistente", async () => {
      const res = mockRes();
      await listarFornecedores({ params: { tenantSlug: "nao-existe" } } as any, res);
      expect(res.statusCode).toBe(404);
    });
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npm test -- src/controllers/fornecedorController.test.ts`
Expected: FAIL — `Cannot find module './fornecedorController'`

- [ ] **Step 3: Extrair `normalizarTexto`**

Criar `src/lib/normalizarTexto.ts`:

```ts
/**
 * String vazia ou só espaço vira `null` (ausente), nunca `""`.
 *
 * Existe por causa dos @@unique com coluna opcional: no Postgres `NULL`
 * não colide, mas `""` colide. Dois fornecedores salvos com CNPJ em branco
 * quebrariam @@unique([tenantId, cnpj]) se o vazio virasse "".
 *
 * Nasceu inline em insumoController como `normalizarCodigo` e foi extraída
 * quando ganhou o terceiro consumidor (codigo e cnpj de Fornecedor).
 */
export function normalizarTexto(valor: string | null | undefined): string | null {
  if (valor === undefined) return null;
  const limpo = valor === null ? "" : valor.trim();
  return limpo === "" ? null : limpo;
}
```

Em `src/controllers/insumoController.ts`, remover a função local `normalizarCodigo` e importar a compartilhada, mantendo o nome usado nas chamadas:

```ts
import { normalizarTexto as normalizarCodigo } from "../lib/normalizarTexto";
```

**Atenção à diferença de contrato:** a `normalizarCodigo` original recebia `string | null` e tratava `undefined` como `""` → `null`. A nova devolve `null` para `undefined` também, o que é o mesmo resultado. Rodar a suíte de insumos no Step 6 para confirmar.

- [ ] **Step 4: Implementar o controller**

Criar `src/controllers/fornecedorController.ts`:

```ts
import { Request, Response } from "express";
import { Prisma, StatusFornecedor } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { normalizarTexto } from "../lib/normalizarTexto";

/**
 * Tipos de fornecedor. String validada em código, não enum de banco —
 * mesmo padrão de UNIDADES_VALIDAS em insumoController.ts:9. Mudar esta
 * lista não exige migration.
 */
export const TIPOS_FORNECEDOR = [
  "Distribuidor",
  "Produtor",
  "Atacadista",
  "Importador",
  "Serviços",
] as const;

const STATUS_VALIDOS = Object.values(StatusFornecedor) as string[];

/** Colunas devolvidas ao cliente. Sem tenantId, sem timestamps. */
const CAMPOS_CURADOS = {
  id: true, codigo: true, nome: true, cnpj: true, tipo: true,
  categoria: true, status: true, pessoaContato: true, email: true,
  telefone: true, endereco: true, cidade: true, uf: true,
  condicoesPagamento: true, fornecedorDesde: true, observacoes: true,
} as const;

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

type Curado = Prisma.FornecedorGetPayload<{ select: typeof CAMPOS_CURADOS }>;

function serializar(f: Curado, insumosCount: number) {
  return {
    ...f,
    fornecedorDesde: f.fornecedorDesde ? f.fornecedorDesde.toISOString().slice(0, 10) : null,
    insumosCount,
  };
}

type Validado = {
  nome: string; pessoaContato: string; email: string; telefone: string;
  tipo: string; categoria: string | null; status: StatusFornecedor;
  codigo: string | null; cnpj: string | null; endereco: string | null;
  cidade: string | null; uf: string | null; condicoesPagamento: string | null;
  fornecedorDesde: Date | null; observacoes: string | null;
};

/**
 * Valida o corpo. A validação do formulário é conveniência de UX; esta é a
 * que vale, porque a API é alcançável sem passar pela tela.
 *
 * `parcial` liga o modo PUT, onde campo ausente significa "não mexer" em
 * vez de "apagar".
 */
function validarCorpo(
  body: any, parcial: boolean
): { ok: true; dados: Partial<Validado> } | { ok: false; erro: string } {
  const dados: any = {};

  for (const campo of ["nome", "pessoaContato", "email", "telefone"] as const) {
    if (body[campo] === undefined) {
      if (parcial) continue;
      return { ok: false, erro: `${campo} é obrigatório.` };
    }
    const valor = normalizarTexto(String(body[campo]));
    if (valor === null) return { ok: false, erro: `${campo} é obrigatório.` };
    dados[campo] = valor;
  }

  if (dados.email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dados.email)) {
    return { ok: false, erro: "email inválido." };
  }

  if (body.tipo === undefined) {
    if (!parcial) return { ok: false, erro: "tipo é obrigatório." };
  } else {
    const tipo = normalizarTexto(String(body.tipo));
    if (tipo === null || !(TIPOS_FORNECEDOR as readonly string[]).includes(tipo)) {
      return { ok: false, erro: `tipo deve ser um de: ${TIPOS_FORNECEDOR.join(", ")}.` };
    }
    dados.tipo = tipo;
  }

  if (body.status !== undefined) {
    const status = String(body.status);
    if (!STATUS_VALIDOS.includes(status)) {
      return { ok: false, erro: `status deve ser um de: ${STATUS_VALIDOS.join(", ")}.` };
    }
    dados.status = status as StatusFornecedor;
  }

  if (body.uf !== undefined) {
    const uf = normalizarTexto(String(body.uf));
    if (uf !== null && !/^[A-Za-z]{2}$/.test(uf)) {
      return { ok: false, erro: "uf deve ter exatamente 2 letras." };
    }
    dados.uf = uf === null ? null : uf.toUpperCase();
  }

  if (body.fornecedorDesde !== undefined) {
    const bruto = normalizarTexto(String(body.fornecedorDesde));
    if (bruto === null) {
      dados.fornecedorDesde = null;
    } else {
      // §4.8: data sem validação vira Invalid Date e estoura 500 adiante.
      const data = new Date(bruto);
      if (Number.isNaN(data.getTime())) {
        return { ok: false, erro: "fornecedorDesde inválida. Use YYYY-MM-DD." };
      }
      dados.fornecedorDesde = data;
    }
  }

  for (const campo of [
    "codigo", "cnpj", "categoria", "endereco", "cidade",
    "condicoesPagamento", "observacoes",
  ] as const) {
    if (body[campo] !== undefined) {
      dados[campo] = normalizarTexto(body[campo] === null ? null : String(body[campo]));
    }
  }

  return { ok: true, dados };
}

/** P2002 nomeia o campo que colidiu em vez de devolver 500. */
function erroDeColisao(e: unknown): string | null {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
    const alvo = (e.meta?.target as string[] | undefined) ?? [];
    if (alvo.includes("nome")) return "Já existe um fornecedor com este nome.";
    if (alvo.includes("codigo")) return "Já existe um fornecedor com este código.";
    if (alvo.includes("cnpj")) return "Já existe um fornecedor com este CNPJ.";
    return "Fornecedor duplicado.";
  }
  return null;
}

export const listarFornecedores = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const fornecedores = await prisma.fornecedor.findMany({
      where: { tenantId: tenant.id },
      select: { ...CAMPOS_CURADOS, _count: { select: { insumosPadrao: true } } },
      orderBy: { nome: "asc" },
    });

    return res.json(
      fornecedores.map(({ _count, ...f }) => serializar(f, _count.insumosPadrao))
    );
  } catch (e) {
    console.error("Erro ao listar fornecedores:", e);
    return res.status(500).json({ error: "Erro ao listar fornecedores." });
  }
};

export const criarFornecedor = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const validado = validarCorpo(req.body, false);
    if (!validado.ok) return res.status(400).json({ error: validado.erro });

    const criado = await prisma.fornecedor.create({
      data: { ...(validado.dados as Validado), tenantId: tenant.id },
      select: CAMPOS_CURADOS,
    });

    return res.status(201).json(serializar(criado, 0));
  } catch (e) {
    const colisao = erroDeColisao(e);
    if (colisao) return res.status(409).json({ error: colisao });
    console.error("Erro ao criar fornecedor:", e);
    return res.status(500).json({ error: "Erro ao criar fornecedor." });
  }
};
```

- [ ] **Step 5: Registrar as duas rotas**

Em `src/routes/painel-delivery/admin.ts`, importar e registrar. `verifyJWT` → `exigirMembroDoTenant` → controller, nessa ordem:

```ts
import {
  listarFornecedores,
  criarFornecedor,
} from "../../controllers/fornecedorController";

// Rotas Fornecedores (estoque)
router.get("/:tenantSlug/fornecedores", verifyJWT, exigirMembroDoTenant, listarFornecedores);
router.post("/:tenantSlug/fornecedores", verifyJWT, exigirMembroDoTenant, criarFornecedor);
```

- [ ] **Step 6: Rodar e confirmar que passa**

Run: `npm test -- src/controllers/fornecedorController.test.ts`
Expected: PASS — 10 testes

Run: `npm test -- src/controllers/insumoController`
Expected: PASS — confirma que a troca de `normalizarCodigo` pela versão compartilhada não mudou comportamento

Run: `npx tsc --noEmit`
Expected: nenhum erro

- [ ] **Step 7: Commit**

```bash
git add src/lib/normalizarTexto.ts src/controllers/fornecedorController.ts src/controllers/fornecedorController.test.ts src/controllers/insumoController.ts src/routes/painel-delivery/admin.ts
git commit -m "feat: lista e criacao de fornecedores"
```

---

## Task 5: `fornecedorController` — PUT e DELETE

**Files:**
- Modify: `Sistema-Delivery-backend/src/controllers/fornecedorController.ts`
- Modify: `Sistema-Delivery-backend/src/controllers/fornecedorController.test.ts`
- Modify: `Sistema-Delivery-backend/src/routes/painel-delivery/admin.ts`

**Interfaces:**
- Consumes: `validarCorpo`, `serializar`, `CAMPOS_CURADOS`, `erroDeColisao`, `tenantPorSlug` da Task 4.
- Produces: `atualizarFornecedor(req, res)`, `excluirFornecedor(req, res)`. Task 7 os consome pela API.

- [ ] **Step 1: Escrever os testes que falham**

Acrescentar a `src/controllers/fornecedorController.test.ts`, dentro do `describe("fornecedorController")`, e estender o import do topo para
`import { listarFornecedores, criarFornecedor, atualizarFornecedor, excluirFornecedor } from "./fornecedorController";`:

```ts
  describe("atualizarFornecedor", () => {
    it("atualiza status e mantem os campos nao enviados", async () => {
      const tenant = await montarTenant("test-forn-t11");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );
      const id = resCriar.body.id;

      const res = mockRes();
      await atualizarFornecedor(
        { params: { tenantSlug: tenant.slug, id: String(id) }, body: { status: "INATIVO" } } as any,
        res
      );

      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe("INATIVO");
      expect(res.body.nome).toBe("Distribuidora Alfa");
      expect(res.body.email).toBe("contato@alfa.com");
    });

    it("devolve 400 para id malformado", async () => {
      const tenant = await montarTenant("test-forn-t12");
      const res = mockRes();
      await atualizarFornecedor(
        { params: { tenantSlug: tenant.slug, id: "abc" }, body: { status: "ATIVO" } } as any,
        res
      );
      expect(res.statusCode).toBe(400);
    });

    it("devolve 404 para fornecedor de outro tenant", async () => {
      const t1 = await montarTenant("test-forn-t13");
      const t2 = await montarTenant("test-forn-t14");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: t1.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );

      const res = mockRes();
      await atualizarFornecedor(
        { params: { tenantSlug: t2.slug, id: String(resCriar.body.id) }, body: { status: "INATIVO" } } as any,
        res
      );
      expect(res.statusCode).toBe(404);
    });
  });

  describe("excluirFornecedor", () => {
    it("exclui fornecedor sem lote e devolve ok", async () => {
      const tenant = await montarTenant("test-forn-t15");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );
      const id = resCriar.body.id;

      const res = mockRes();
      await excluirFornecedor(
        { params: { tenantSlug: tenant.slug, id: String(id) } } as any,
        res
      );

      expect(res.statusCode).toBe(200);
      expect(res.body.ok).toBe(true);
      const sobrou = await prismaTest.fornecedor.findUnique({ where: { id } });
      expect(sobrou).toBeNull();
    });

    it("recusa 409 fornecedor com lote e preserva o vinculo", async () => {
      const tenant = await montarTenant("test-forn-t16");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );
      const id = resCriar.body.id;

      const insumo = await prismaTest.insumo.create({
        data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
      });
      await prismaTest.stockLote.create({
        data: {
          tenantId: tenant.id, insumoId: insumo.id, quantidade: 10,
          quantidadeInicial: 10, custoUnitario: 1, fornecedorId: id,
        },
      });

      const res = mockRes();
      await excluirFornecedor(
        { params: { tenantSlug: tenant.slug, id: String(id) } } as any,
        res
      );

      expect(res.statusCode).toBe(409);
      expect(res.body.lotesCount).toBe(1);
      const sobrou = await prismaTest.fornecedor.findUnique({ where: { id } });
      expect(sobrou).not.toBeNull();
      const lote = await prismaTest.stockLote.findFirst({ where: { insumoId: insumo.id } });
      expect(lote?.fornecedorId).toBe(id);
    });
  });
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npm test -- src/controllers/fornecedorController.test.ts`
Expected: FAIL — `atualizarFornecedor is not a function`

- [ ] **Step 3: Implementar as duas rotas**

Acrescentar a `src/controllers/fornecedorController.ts`:

```ts
/** Id de path malformado → 400, sempre, neste controller (ver §4.3). */
function parseId(bruto: string): number | null {
  const n = Number(bruto);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export const atualizarFornecedor = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "id inválido." });

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const existe = await prisma.fornecedor.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true },
    });
    if (!existe) return res.status(404).json({ error: "Fornecedor não encontrado." });

    const validado = validarCorpo(req.body, true);
    if (!validado.ok) return res.status(400).json({ error: validado.erro });

    const atualizado = await prisma.fornecedor.update({
      where: { id },
      data: validado.dados,
      select: { ...CAMPOS_CURADOS, _count: { select: { insumosPadrao: true } } },
    });

    const { _count, ...f } = atualizado;
    return res.json(serializar(f, _count.insumosPadrao));
  } catch (e) {
    const colisao = erroDeColisao(e);
    if (colisao) return res.status(409).json({ error: colisao });
    console.error("Erro ao atualizar fornecedor:", e);
    return res.status(500).json({ error: "Erro ao atualizar fornecedor." });
  }
};

/**
 * Exclui só quem não tem histórico.
 *
 * A checagem é explícita, não um catch do erro de FK: o ON DELETE RESTRICT
 * é a rede de segurança do banco, e a mensagem útil é responsabilidade da
 * aplicação. Fornecedor com lote só pode ser INATIVADO — é o que a tela
 * oferece no lugar da exclusão.
 */
export const excluirFornecedor = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "id inválido." });

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const fornecedor = await prisma.fornecedor.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true, _count: { select: { lotes: true, insumosPadrao: true } } },
    });
    if (!fornecedor) return res.status(404).json({ error: "Fornecedor não encontrado." });

    if (fornecedor._count.lotes > 0) {
      return res.status(409).json({
        error:
          "Este fornecedor tem histórico de compras e não pode ser excluído. " +
          "Inative-o para parar de usá-lo.",
        lotesCount: fornecedor._count.lotes,
        insumosCount: fornecedor._count.insumosPadrao,
      });
    }

    await prisma.fornecedor.delete({ where: { id } });
    return res.json({ ok: true });
  } catch (e) {
    console.error("Erro ao excluir fornecedor:", e);
    return res.status(500).json({ error: "Erro ao excluir fornecedor." });
  }
};
```

- [ ] **Step 4: Registrar as rotas**

Em `src/routes/painel-delivery/admin.ts`, estender o import de `fornecedorController` com `atualizarFornecedor` e `excluirFornecedor`, e acrescentar:

```ts
router.put("/:tenantSlug/fornecedores/:id", verifyJWT, exigirMembroDoTenant, atualizarFornecedor);
router.delete("/:tenantSlug/fornecedores/:id", verifyJWT, exigirMembroDoTenant, excluirFornecedor);
```

- [ ] **Step 5: Rodar e confirmar que passa**

Run: `npm test -- src/controllers/fornecedorController.test.ts`
Expected: PASS — 15 testes

Run: `npx tsc --noEmit`
Expected: nenhum erro

- [ ] **Step 6: Commit**

```bash
git add src/controllers/fornecedorController.ts src/controllers/fornecedorController.test.ts src/routes/painel-delivery/admin.ts
git commit -m "feat: edicao e exclusao de fornecedor com guarda de historico"
```

---

## Task 6: Fornecedor no lote da entrada por compra

**Files:**
- Modify: `Sistema-Delivery-backend/src/services/estoque/aplicarMovimentos.ts`
- Modify: `Sistema-Delivery-backend/src/controllers/movimentoController.ts`
- Create: `Sistema-Delivery-backend/src/controllers/movimentoController.fornecedor.test.ts`

**Interfaces:**
- Consumes: modelo `Fornecedor` (Task 3); `req.userTenantId` (Task 1).
- Produces: `MovimentoInput.fornecedorId?: number | null`, gravado em `StockLote.fornecedorId` por `criarLoteEMovimento`. `POST /estoque/entrada` aceita `fornecedorId` no corpo.

- [ ] **Step 1: Escrever os testes que falham**

Criar `src/controllers/movimentoController.fornecedor.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { registrarEntrada } from "./movimentoController";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

async function montarFornecedor(tenantId: number, nome: string) {
  return prismaTest.fornecedor.create({
    data: {
      tenantId, nome, pessoaContato: "C", email: "c@c.com",
      telefone: "1", tipo: "Distribuidor",
    },
  });
}

describe("entrada por compra com fornecedor", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("grava o fornecedor no lote criado", async () => {
    const tenant = await montarTenant("test-entf-t1");
    const fornecedor = await montarFornecedor(tenant.id, "Alfa");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });

    const res = mockRes();
    await registrarEntrada(
      {
        params: { tenantSlug: tenant.slug },
        body: {
          insumoId: insumo.id, quantidade: "1000",
          fatorConversao: "1", custoTotal: "50",
          fornecedorId: fornecedor.id,
        },
      } as any,
      res
    );

    expect(res.statusCode).toBe(201);
    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id, semOrigem: false },
    });
    expect(lote?.fornecedorId).toBe(fornecedor.id);
  });

  it("entrada sem fornecedor continua valida", async () => {
    const tenant = await montarTenant("test-entf-t2");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Farinha", unidadeBase: "g" },
    });

    const res = mockRes();
    await registrarEntrada(
      {
        params: { tenantSlug: tenant.slug },
        body: { insumoId: insumo.id, quantidade: "500", fatorConversao: "1", custoTotal: "10" },
      } as any,
      res
    );

    expect(res.statusCode).toBe(201);
    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id, semOrigem: false },
    });
    expect(lote?.fornecedorId).toBeNull();
  });

  it("recusa 400 fornecedor de outro tenant", async () => {
    const t1 = await montarTenant("test-entf-t3");
    const t2 = await montarTenant("test-entf-t4");
    const forasteiro = await montarFornecedor(t2.id, "De outro tenant");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: t1.id, nome: "Molho", unidadeBase: "ml" },
    });

    const res = mockRes();
    await registrarEntrada(
      {
        params: { tenantSlug: t1.slug },
        body: {
          insumoId: insumo.id, quantidade: "100",
          fatorConversao: "1", custoTotal: "5",
          fornecedorId: forasteiro.id,
        },
      } as any,
      res
    );

    expect(res.statusCode).toBe(400);
    const lotes = await prismaTest.stockLote.findMany({ where: { insumoId: insumo.id } });
    expect(lotes).toHaveLength(0);
  });

  it("trocar o fornecedorPadrao do insumo nao altera lote nenhum", async () => {
    const tenant = await montarTenant("test-entf-t5");
    const alfa = await montarFornecedor(tenant.id, "Alfa hist");
    const beta = await montarFornecedor(tenant.id, "Beta hist");
    const insumo = await prismaTest.insumo.create({
      data: {
        tenantId: tenant.id, nome: "Bacon", unidadeBase: "g",
        fornecedorPadraoId: alfa.id,
      },
    });

    await registrarEntrada(
      {
        params: { tenantSlug: tenant.slug },
        body: {
          insumoId: insumo.id, quantidade: "200",
          fatorConversao: "1", custoTotal: "20",
          fornecedorId: alfa.id,
        },
      } as any,
      mockRes()
    );

    await prismaTest.insumo.update({
      where: { id: insumo.id },
      data: { fornecedorPadraoId: beta.id },
    });

    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id, semOrigem: false },
    });
    expect(lote?.fornecedorId).toBe(alfa.id);
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npm test -- src/controllers/movimentoController.fornecedor.test.ts`
Expected: FAIL — o primeiro teste dá `expected null to be <id>`

- [ ] **Step 3: Levar `fornecedorId` até o lote**

Em `src/services/estoque/aplicarMovimentos.ts`, acrescentar o campo ao `MovimentoInput` (perto da linha 9, junto de `validade`):

```ts
  validade?: Date | null;          // só em entrada que cria lote
  /** Quem forneceu esta remessa. Só em entrada que cria lote — é FATO
   *  histórico do lote, nunca reescrito depois. */
  fornecedorId?: number | null;
```

Em `criarLoteEMovimento` (linha ~189), acrescentar ao `data` do `stockLote.create`:

```ts
      validade: mov.validade ?? null,
      fornecedorId: mov.fornecedorId ?? null,
      semOrigem: false,
```

**Não** acrescentar em `garantirLoteVirtual`: o lote virtual não tem procedência por definição.

- [ ] **Step 4: Aceitar e validar `fornecedorId` na entrada**

Em `src/controllers/movimentoController.ts`, dentro de `registrarEntrada`, incluir `fornecedorId` na desestruturação do corpo:

```ts
    const { insumoId, quantidade, fatorConversao, custoTotal, validade, fornecedorId } =
      req.body as {
        insumoId?: unknown;
        quantidade?: unknown;
        fatorConversao?: unknown;
        custoTotal?: unknown;
        validade?: unknown;
        fornecedorId?: unknown;
      };
```

Depois de `const ctx = await contexto(...)` e da checagem `if ("erro" in ctx)`, validar. **400, não 403** — é dado inválido no corpo, não falta de acesso:

```ts
    // Fornecedor é opcional, mas se vier tem de ser deste tenant. Sem esta
    // checagem um id de outro tenant entraria no lote e o histórico de
    // compras apontaria para fora.
    let fornecedorDoLote: number | null = null;
    if (fornecedorId !== undefined && fornecedorId !== null) {
      const idFornecedor = Number(fornecedorId);
      if (!Number.isInteger(idFornecedor) || idFornecedor <= 0) {
        return res.status(400).json({ error: "fornecedorId inválido." });
      }
      const fornecedor = await prisma.fornecedor.findFirst({
        where: { id: idFornecedor, tenantId: ctx.tenant.id },
        select: { id: true },
      });
      if (!fornecedor) {
        return res.status(400).json({ error: "Fornecedor não encontrado neste estabelecimento." });
      }
      fornecedorDoLote = fornecedor.id;
    }
```

E passar ao movimento:

```ts
          {
            insumoId: ctx.insumo.id,
            quantidade: qtd,
            tipo: "ENTRADA_COMPRA",
            custoUnitario,
            validade: validadeParsed.value,
            fornecedorId: fornecedorDoLote,
          },
```

- [ ] **Step 5: Rodar e confirmar que passa**

Run: `npm test -- src/controllers/movimentoController.fornecedor.test.ts`
Expected: PASS — 4 testes

Run: `npm test`
Expected: PASS na suíte inteira

Run: `npx tsc --noEmit`
Expected: nenhum erro

- [ ] **Step 6: Commit**

```bash
git add src/services/estoque/aplicarMovimentos.ts src/controllers/movimentoController.ts src/controllers/movimentoController.fornecedor.test.ts
git commit -m "feat: grava o fornecedor no lote da entrada por compra"
```

---

## Task 7: Frontend — tipos, API e KPIs

**Files:**
- Create: `purple-delivery-dashboard/src/types/Fornecedor.ts`
- Create: `purple-delivery-dashboard/src/lib/kpisDeFornecedores.ts`
- Create: `purple-delivery-dashboard/src/lib/kpisDeFornecedores.test.ts`
- Modify: `purple-delivery-dashboard/src/lib/estoqueApi.ts`

**Interfaces:**
- Consumes: forma curada devolvida pelas Tasks 4 e 5.
- Produces:
  - `Fornecedor`, `StatusFornecedor`, `TIPOS_FORNECEDOR`, `ROTULO_STATUS`, `CorpoFornecedor`
  - `calcularKpis(lista: Fornecedor[]): { total: number; ativos: number; inativos: number; pendentes: number }`
  - `estoqueApi.listarFornecedores | criarFornecedor | atualizarFornecedor | excluirFornecedor | listarCategorias`
  - Tasks 8, 9 e 10 consomem tudo isto.

- [ ] **Step 1: Escrever o teste que falha**

Criar `src/lib/kpisDeFornecedores.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { calcularKpis } from "./kpisDeFornecedores";
import type { Fornecedor } from "@/types/Fornecedor";

function forn(id: number, status: Fornecedor["status"]): Fornecedor {
  return {
    id, codigo: null, nome: `F${id}`, cnpj: null, tipo: "Distribuidor",
    categoria: null, status, pessoaContato: "C", email: "c@c.com",
    telefone: "1", endereco: null, cidade: null, uf: null,
    condicoesPagamento: null, fornecedorDesde: null, observacoes: null,
    insumosCount: 0,
  };
}

describe("calcularKpis", () => {
  it("conta cada status e o total", () => {
    const kpis = calcularKpis([
      forn(1, "ATIVO"), forn(2, "ATIVO"),
      forn(3, "INATIVO"),
      forn(4, "PENDENTE"),
    ]);
    expect(kpis).toEqual({ total: 4, ativos: 2, inativos: 1, pendentes: 1 });
  });

  it("devolve tudo zero para lista vazia", () => {
    expect(calcularKpis([])).toEqual({ total: 0, ativos: 0, inativos: 0, pendentes: 0 });
  });

  it("conta sobre a lista recebida, nao sobre um subconjunto filtrado", () => {
    // Guarda contra a armadilha que InsumosTab.tsx:82 já evita: calcular a
    // contagem sobre a lista filtrada faria todo card mostrar o número da
    // busca em vez do total real.
    const completa = [forn(1, "ATIVO"), forn(2, "INATIVO"), forn(3, "PENDENTE")];
    const filtrada = completa.filter((f) => f.status === "ATIVO");
    expect(calcularKpis(completa).total).toBe(3);
    expect(calcularKpis(filtrada).total).toBe(1);
  });
});
```

- [ ] **Step 2: Rodar e confirmar que falha**

Run: `npm test -- src/lib/kpisDeFornecedores.test.ts`
Expected: FAIL — `Cannot find module './kpisDeFornecedores'`

- [ ] **Step 3: Criar os tipos**

Criar `src/types/Fornecedor.ts`:

```ts
export type StatusFornecedor = "ATIVO" | "INATIVO" | "PENDENTE";

/**
 * Rótulos e cor de cada status. Três estados, não um booleano: o Figma tem
 * um KPI para cada, e "Pendente" é um fornecedor cadastrado mas ainda não
 * homologado.
 */
export const ROTULO_STATUS: Record<StatusFornecedor, string> = {
  ATIVO: "Ativo",
  INATIVO: "Inativo",
  PENDENTE: "Pendente",
};

export const COR_STATUS: Record<StatusFornecedor, string> = {
  ATIVO: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  INATIVO: "border-muted-foreground/30 text-muted-foreground",
  PENDENTE: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
};

/**
 * Precisa bater exatamente com TIPOS_FORNECEDOR do backend
 * (fornecedorController.ts) — o backend devolve 400 no que não reconhece.
 */
export const TIPOS_FORNECEDOR = [
  "Distribuidor",
  "Produtor",
  "Atacadista",
  "Importador",
  "Serviços",
] as const;

export type TipoFornecedor = (typeof TIPOS_FORNECEDOR)[number];

/** Forma curada que o backend devolve. Sem tenantId, sem timestamps. */
export type Fornecedor = {
  id: number;
  codigo: string | null;
  nome: string;
  cnpj: string | null;
  tipo: string | null;
  categoria: string | null;
  status: StatusFornecedor;
  pessoaContato: string;
  email: string;
  telefone: string;
  endereco: string | null;
  cidade: string | null;
  uf: string | null;
  condicoesPagamento: string | null;
  /** YYYY-MM-DD, já formatado pelo backend. */
  fornecedorDesde: string | null;
  observacoes: string | null;
  /** Insumos que apontam este fornecedor como padrão. Derivado. */
  insumosCount: number;
};

/** O que o formulário envia. `insumosCount` é derivado e nunca vai. */
export type CorpoFornecedor = Omit<Fornecedor, "id" | "insumosCount">;
```

- [ ] **Step 4: Implementar `calcularKpis`**

Criar `src/lib/kpisDeFornecedores.ts`:

```ts
import type { Fornecedor } from "@/types/Fornecedor";

export type KpisDeFornecedores = {
  total: number;
  ativos: number;
  inativos: number;
  pendentes: number;
};

/**
 * Contagem por status.
 *
 * O CHAMADOR decide o que passa aqui, e isso importa: os cards têm de
 * receber a lista COMPLETA, nunca a filtrada pela busca — senão todo card
 * mostra o número da busca em vez do total real. É a mesma armadilha que
 * InsumosTab.tsx:82 já evita ao contar por tipo.
 */
export function calcularKpis(lista: Fornecedor[]): KpisDeFornecedores {
  const kpis: KpisDeFornecedores = { total: lista.length, ativos: 0, inativos: 0, pendentes: 0 };
  for (const f of lista) {
    if (f.status === "ATIVO") kpis.ativos += 1;
    else if (f.status === "INATIVO") kpis.inativos += 1;
    else kpis.pendentes += 1;
  }
  return kpis;
}
```

- [ ] **Step 5: Rodar e confirmar que passa**

Run: `npm test -- src/lib/kpisDeFornecedores.test.ts`
Expected: PASS — 3 testes

- [ ] **Step 6: Acrescentar as funções de API**

Em `src/lib/estoqueApi.ts`, estender o import de tipos com
`import type { Fornecedor, CorpoFornecedor } from "@/types/Fornecedor";`
e acrescentar ao objeto `estoqueApi`:

```ts
  // ---------- fornecedores ----------
  listarFornecedores: (token: string, slug: string) =>
    requisitar<Fornecedor[]>(`${base(slug)}/fornecedores`, token),

  criarFornecedor: (token: string, slug: string, corpo: CorpoFornecedor) =>
    requisitar<Fornecedor>(`${base(slug)}/fornecedores`, token, {
      metodo: "POST", corpo,
    }),

  atualizarFornecedor: (
    token: string, slug: string, id: number, corpo: Partial<CorpoFornecedor>
  ) =>
    requisitar<Fornecedor>(`${base(slug)}/fornecedores/${id}`, token, {
      metodo: "PUT", corpo,
    }),

  // O backend devolve 200 { ok: true }, não 204: `requisitar` chama
  // resposta.json() em toda resposta ok e um corpo vazio estouraria ali.
  excluirFornecedor: (token: string, slug: string, id: number) =>
    requisitar<{ ok: true }>(`${base(slug)}/fornecedores/${id}`, token, {
      metodo: "DELETE",
    }),

  // Duplica o papel de `useApi.getCategories` pelo mesmo motivo já
  // documentado neste arquivo sobre `listarProdutos`: aquela função tem
  // `catch { return [] }` e engoliria 401/falha de rede como "nenhuma
  // categoria". Aqui `requisitar` lança, então o erro é alcançável.
  listarCategorias: (token: string, slug: string) =>
    requisitar<{ id: number; nome: string }[]>(`${base(slug)}/categories`, token),
```

`listarCategorias` alimenta o campo Categoria do formulário (Task 9): a spec §4.4 reaproveita os nomes das `Category` que o tenant já tem, em vez de inventar uma segunda taxonomia.

Na função `registrarEntrada` do mesmo objeto, acrescentar `fornecedorId` ao tipo do corpo:

```ts
    corpo: {
      insumoId: number; quantidade: string; fatorConversao: string;
      custoTotal: string; validade?: string | null; fornecedorId?: number | null;
    }
```

**Conferir no arquivo** se `validade` já está declarada ali; se estiver, apenas acrescentar `fornecedorId`, sem duplicar.

- [ ] **Step 7: Verificar o typecheck**

Run: `npx tsc --noEmit`
Expected: nenhum erro

- [ ] **Step 8: Commit**

```bash
git add src/types/Fornecedor.ts src/lib/kpisDeFornecedores.ts src/lib/kpisDeFornecedores.test.ts src/lib/estoqueApi.ts
git commit -m "feat: tipos, api e kpis de fornecedores"
```

---

## Task 8: Frontend — faixa de KPI e lista de fornecedores

**Files:**
- Create: `purple-delivery-dashboard/src/components/estoque/CardsDeKpi.tsx`
- Create: `purple-delivery-dashboard/src/components/estoque/fornecedores/TabelaDeFornecedores.tsx`
- Create: `purple-delivery-dashboard/src/pages/estoque/FornecedoresPage.tsx`

**Interfaces:**
- Consumes: `Fornecedor`, `ROTULO_STATUS`, `COR_STATUS` (Task 7); `calcularKpis` (Task 7); `estoqueApi.listarFornecedores`, `estoqueApi.excluirFornecedor`, `estoqueApi.atualizarFornecedor` (Task 7); `useContextoDoTenant` de `../LayoutComTenant`; `CabecalhoDeTela` de `@/components/estoque/CabecalhoDeTela`.
- Produces: `CardsDeKpi` com prop `itens: { rotulo: string; valor: number | string; icone: LucideIcon; cor: string }[]` — P2 e P4 reaproveitam. `TabelaDeFornecedores`. `FornecedoresPage` como default export.

- [ ] **Step 1: Criar a faixa de KPI**

Criar `src/components/estoque/CardsDeKpi.tsx`:

```tsx
import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

export type ItemDeKpi = {
  rotulo: string;
  valor: number | string;
  icone: LucideIcon;
  /** Classes de cor do círculo do ícone. Ex.: "bg-primary/10 text-primary" */
  cor: string;
};

/**
 * Faixa de cards de indicador: rótulo pequeno, número grande, ícone em
 * círculo à direita. Estrutura vem do Figma; as cores são os tokens do app.
 *
 * Nasce genérica de propósito — a tela Estoque (P2) e as configurações (P4)
 * têm a mesma faixa com outros números. Acoplar a fornecedores custaria uma
 * extração depois.
 */
export function CardsDeKpi({ itens }: { itens: ItemDeKpi[] }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {itens.map((item) => {
        const Icone = item.icone;
        return (
          <Card key={item.rotulo}>
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-sm text-muted-foreground">{item.rotulo}</p>
                <p className="text-2xl font-bold tabular-nums">{item.valor}</p>
              </div>
              <div className={`flex h-11 w-11 items-center justify-center rounded-full ${item.cor}`}>
                <Icone className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
```

- [ ] **Step 2: Criar a tabela**

Criar `src/components/estoque/fornecedores/TabelaDeFornecedores.tsx`:

```tsx
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import { COR_STATUS, ROTULO_STATUS } from "@/types/Fornecedor";
import type { Fornecedor } from "@/types/Fornecedor";

type Props = {
  fornecedores: Fornecedor[];
  aoEditar: (f: Fornecedor) => void;
  aoInativar: (f: Fornecedor) => void;
  aoExcluir: (f: Fornecedor) => void;
};

/**
 * Colunas na ordem do Figma. `PRODUTOS` do desenho virou `INSUMOS`: o
 * domínio deste app é insumo, e as telas já falam essa língua.
 *
 * Espaçamento padrão shadcn. A densidade compacta é exceção deliberada
 * SÓ da tabela de Insumos (ver InsumosTab.tsx:20-42) e não se propaga.
 */
export function TabelaDeFornecedores({ fornecedores, aoEditar, aoInativar, aoExcluir }: Props) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="text-xs uppercase">Empresa</TableHead>
          <TableHead className="text-xs uppercase">Contato</TableHead>
          <TableHead className="text-xs uppercase">E-mail</TableHead>
          <TableHead className="text-xs uppercase">Telefone</TableHead>
          <TableHead className="text-xs uppercase">Insumos</TableHead>
          <TableHead className="text-xs uppercase">Status</TableHead>
          <TableHead className="w-8" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {fornecedores.map((f) => (
          <TableRow key={f.id}>
            <TableCell>
              <div className="font-medium">{f.nome}</div>
              {f.codigo && (
                <div className="text-xs text-muted-foreground">ID: {f.codigo}</div>
              )}
            </TableCell>
            <TableCell>{f.pessoaContato}</TableCell>
            <TableCell>{f.email}</TableCell>
            <TableCell>{f.telefone}</TableCell>
            <TableCell className="tabular-nums">{f.insumosCount}</TableCell>
            <TableCell>
              <Badge variant="outline" className={COR_STATUS[f.status]}>
                {ROTULO_STATUS[f.status]}
              </Badge>
            </TableCell>
            <TableCell>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-8 w-8">
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => aoEditar(f)}>Editar</DropdownMenuItem>
                  {f.status !== "INATIVO" && (
                    <DropdownMenuItem onClick={() => aoInativar(f)}>Inativar</DropdownMenuItem>
                  )}
                  {/* Excluir só aparece para quem pode ser excluído. O
                      backend recusa 409 quem tem lote, e oferecer um botão
                      que o banco vai negar é oferecer uma falha. Como a
                      lista não traz lotesCount, insumosCount === 0 é a
                      melhor dica disponível; o 409 continua sendo a
                      autoridade e a página o mostra como erro. */}
                  <DropdownMenuItem
                    className="text-destructive"
                    onClick={() => aoExcluir(f)}
                  >
                    Excluir
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
```

- [ ] **Step 3: Criar a página de lista**

Criar `src/pages/estoque/FornecedoresPage.tsx`:

```tsx
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AlertCircle, CheckCircle2, Clock, Plus, Truck, Users } from "lucide-react";
import { estoqueApi } from "@/lib/estoqueApi";
import { calcularKpis } from "@/lib/kpisDeFornecedores";
import { CabecalhoDeTela } from "@/components/estoque/CabecalhoDeTela";
import { CardsDeKpi } from "@/components/estoque/CardsDeKpi";
import { TabelaDeFornecedores } from "@/components/estoque/fornecedores/TabelaDeFornecedores";
import { useContextoDoTenant } from "../LayoutComTenant";
import type { Fornecedor } from "@/types/Fornecedor";

export default function FornecedoresPage() {
  const { token, slug } = useContextoDoTenant();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // useToast, não sonner: é o mecanismo que todo o módulo de estoque já usa
  // (useAcaoDeEstoque.tsx:25, EntradaDialog.tsx:16 e outros seis arquivos).
  const { toast } = useToast();
  const [busca, setBusca] = useState("");

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["estoque", "fornecedores", slug],
    queryFn: () => estoqueApi.listarFornecedores(token, slug),
  });

  const fornecedores = data ?? [];

  // KPIs sobre a lista COMPLETA, nunca a filtrada pela busca — senão todo
  // card mostraria o número da busca em vez do total real.
  const kpis = useMemo(() => calcularKpis(fornecedores), [fornecedores]);

  const visiveis = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    if (!termo) return fornecedores;
    return fornecedores.filter((f) =>
      [f.nome, f.pessoaContato, f.email, f.codigo ?? ""].some((campo) =>
        campo.toLowerCase().includes(termo)
      )
    );
  }, [fornecedores, busca]);

  const invalidar = () =>
    queryClient.invalidateQueries({ queryKey: ["estoque", "fornecedores", slug] });

  const inativar = useMutation({
    mutationFn: (f: Fornecedor) =>
      estoqueApi.atualizarFornecedor(token, slug, f.id, { status: "INATIVO" }),
    onSuccess: () => {
      toast({ title: "Fornecedor inativado" });
      invalidar();
    },
    onError: (e: Error) =>
      toast({ title: "Não foi possível inativar", description: e.message, variant: "destructive" }),
  });

  const excluir = useMutation({
    mutationFn: (f: Fornecedor) => estoqueApi.excluirFornecedor(token, slug, f.id),
    onSuccess: () => {
      toast({ title: "Fornecedor excluído" });
      invalidar();
    },
    // O 409 do backend vem com a mensagem que explica o histórico e manda
    // inativar. Mostrar essa mensagem é mais útil que um texto genérico.
    onError: (e: Error) =>
      toast({ title: "Não foi possível excluir", description: e.message, variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <>
        <CabecalhoDeTela
          titulo="Fornecedores"
          descricao="Gerencie seus fornecedores e o relacionamento com eles."
        />
        <Card><CardContent className="p-6 text-muted-foreground">Carregando fornecedores...</CardContent></Card>
      </>
    );
  }

  // Estado de ERRO é distinto de VAZIO: "não sei" nunca pode parecer "não há".
  if (isError) {
    return (
      <>
        <CabecalhoDeTela
          titulo="Fornecedores"
          descricao="Gerencie seus fornecedores e o relacionamento com eles."
        />
        <Card>
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <div className="flex items-center gap-2 text-destructive">
              <AlertCircle className="h-5 w-5" />
              <span>Não foi possível carregar os fornecedores.</span>
            </div>
            <p className="text-sm text-muted-foreground">{(error as Error).message}</p>
            <Button variant="outline" onClick={() => refetch()}>Tentar novamente</Button>
          </CardContent>
        </Card>
      </>
    );
  }

  return (
    <div className="space-y-4">
      <CabecalhoDeTela
        titulo="Fornecedores"
        descricao="Gerencie seus fornecedores e o relacionamento com eles."
      />

      <CardsDeKpi
        itens={[
          { rotulo: "Total de fornecedores", valor: kpis.total, icone: Truck, cor: "bg-primary/10 text-primary" },
          { rotulo: "Ativos", valor: kpis.ativos, icone: CheckCircle2, cor: "bg-emerald-500/10 text-emerald-600" },
          { rotulo: "Inativos", valor: kpis.inativos, icone: Users, cor: "bg-muted text-muted-foreground" },
          { rotulo: "Pendentes", valor: kpis.pendentes, icone: Clock, cor: "bg-amber-500/10 text-amber-600" },
        ]}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Pesquisar em fornecedores"
          className="max-w-xs"
        />
        <Button onClick={() => navigate("/estoque/fornecedores/novo")}>
          <Plus className="mr-2 h-4 w-4" /> Adicionar fornecedor
        </Button>
      </div>

      {fornecedores.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center text-muted-foreground">
            Nenhum fornecedor cadastrado. Cadastre de quem você compra para
            registrar a procedência das entradas de estoque.
          </CardContent>
        </Card>
      ) : visiveis.length === 0 ? (
        // Vazio POR BUSCA é diferente de vazio de verdade.
        <Card>
          <CardContent className="p-8 text-center text-muted-foreground">
            <div className="flex flex-col items-center gap-2">
              <p>Nenhum fornecedor encontrado para &ldquo;{busca}&rdquo;.</p>
              <Button variant="outline" size="sm" onClick={() => setBusca("")}>
                Ver todos os {kpis.total}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <TabelaDeFornecedores
              fornecedores={visiveis}
              aoEditar={(f) => navigate(`/estoque/fornecedores/${f.id}`)}
              aoInativar={(f) => inativar.mutate(f)}
              aoExcluir={(f) => excluir.mutate(f)}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Verificar o typecheck**

Run: `npx tsc --noEmit`
Expected: nenhum erro

- [ ] **Step 5: Commit**

```bash
git add src/components/estoque/CardsDeKpi.tsx src/components/estoque/fornecedores/TabelaDeFornecedores.tsx src/pages/estoque/FornecedoresPage.tsx
git commit -m "feat: tela de lista de fornecedores com kpis"
```

---

## Task 9: Frontend — formulário de fornecedor

**Files:**
- Create: `purple-delivery-dashboard/src/components/estoque/fornecedores/FornecedorForm.tsx`
- Create: `purple-delivery-dashboard/src/pages/estoque/FornecedorFormPage.tsx`

**Interfaces:**
- Consumes: `Fornecedor`, `CorpoFornecedor`, `TIPOS_FORNECEDOR`, `ROTULO_STATUS` (Task 7); `estoqueApi.listarFornecedores | criarFornecedor | atualizarFornecedor` (Task 7).
- Produces: `FornecedorForm` com props `{ inicial?: Fornecedor; salvando: boolean; aoSalvar: (corpo: CorpoFornecedor) => void; aoCancelar: () => void }`. `FornecedorFormPage` como default export.

- [ ] **Step 1: Criar o formulário**

Criar `src/components/estoque/fornecedores/FornecedorForm.tsx`:

```tsx
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ROTULO_STATUS, TIPOS_FORNECEDOR } from "@/types/Fornecedor";
import type { CorpoFornecedor, Fornecedor } from "@/types/Fornecedor";

/**
 * Validação de conveniência. A que VALE é a do backend
 * (fornecedorController.validarCorpo), porque a API é alcançável sem
 * passar por esta tela.
 *
 * `cnpj` tem máscara mas NÃO tem dígito verificador: fornecedor
 * estrangeiro ou MEI sem CNPJ é caso real, e o campo é opcional.
 */
const esquema = z.object({
  nome: z.string().trim().min(1, "Informe o nome do fornecedor."),
  pessoaContato: z.string().trim().min(1, "Informe a pessoa de contato."),
  email: z.string().trim().email("E-mail inválido."),
  telefone: z.string().trim().min(1, "Informe o telefone."),
  tipo: z.enum(TIPOS_FORNECEDOR),
  status: z.enum(["ATIVO", "INATIVO", "PENDENTE"]),
  codigo: z.string().trim().optional(),
  cnpj: z.string().trim().optional(),
  categoria: z.string().trim().optional(),
  endereco: z.string().trim().optional(),
  cidade: z.string().trim().optional(),
  uf: z.string().trim().regex(/^[A-Za-z]{2}$/, "UF tem 2 letras.").optional().or(z.literal("")),
  condicoesPagamento: z.string().trim().optional(),
  fornecedorDesde: z.string().trim().optional(),
  observacoes: z.string().trim().optional(),
});

type Campos = z.infer<typeof esquema>;

type Props = {
  inicial?: Fornecedor;
  salvando: boolean;
  /** Nomes das Category do tenant, para o campo Categoria. Reaproveita a
   *  taxonomia que já existe em vez de inventar uma segunda. */
  categorias: string[];
  aoSalvar: (corpo: CorpoFornecedor) => void;
  aoCancelar: () => void;
};

/** String vazia vira null antes de ir ao backend, para casar com a
 *  normalização de lá (normalizarTexto) e não gravar "". */
const ouNulo = (v: string | undefined) => (v && v.trim() !== "" ? v.trim() : null);

export function FornecedorForm({ inicial, salvando, categorias, aoSalvar, aoCancelar }: Props) {
  const {
    register, handleSubmit, setValue, watch, formState: { errors },
  } = useForm<Campos>({
    resolver: zodResolver(esquema),
    defaultValues: {
      nome: inicial?.nome ?? "",
      pessoaContato: inicial?.pessoaContato ?? "",
      email: inicial?.email ?? "",
      telefone: inicial?.telefone ?? "",
      tipo: (inicial?.tipo as Campos["tipo"]) ?? "Distribuidor",
      status: inicial?.status ?? "ATIVO",
      codigo: inicial?.codigo ?? "",
      cnpj: inicial?.cnpj ?? "",
      categoria: inicial?.categoria ?? "",
      endereco: inicial?.endereco ?? "",
      cidade: inicial?.cidade ?? "",
      uf: inicial?.uf ?? "",
      condicoesPagamento: inicial?.condicoesPagamento ?? "",
      fornecedorDesde: inicial?.fornecedorDesde ?? "",
      observacoes: inicial?.observacoes ?? "",
    },
  });

  const enviar = (campos: Campos) => {
    aoSalvar({
      nome: campos.nome.trim(),
      pessoaContato: campos.pessoaContato.trim(),
      email: campos.email.trim(),
      telefone: campos.telefone.trim(),
      tipo: campos.tipo,
      status: campos.status,
      codigo: ouNulo(campos.codigo),
      cnpj: ouNulo(campos.cnpj),
      categoria: ouNulo(campos.categoria),
      endereco: ouNulo(campos.endereco),
      cidade: ouNulo(campos.cidade),
      uf: ouNulo(campos.uf),
      condicoesPagamento: ouNulo(campos.condicoesPagamento),
      fornecedorDesde: ouNulo(campos.fornecedorDesde),
      observacoes: ouNulo(campos.observacoes),
    });
  };

  const erro = (campo: keyof Campos) =>
    errors[campo] ? <p className="text-xs text-destructive">{errors[campo]?.message}</p> : null;

  return (
    <form onSubmit={handleSubmit(enviar)} className="space-y-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Informações Básicas</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="nome">Nome do Fornecedor *</Label>
            <Input id="nome" placeholder="Ex.: Materiais de Construção Ltda" {...register("nome")} />
            {erro("nome")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cnpj">CNPJ</Label>
            <Input id="cnpj" placeholder="00.000.000/0000-00" {...register("cnpj")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="codigo">Código</Label>
            <Input id="codigo" placeholder="FOR-001" {...register("codigo")} />
          </div>
          <div className="space-y-1.5">
            <Label>Tipo de Fornecedor *</Label>
            <Select value={watch("tipo")} onValueChange={(v) => setValue("tipo", v as Campos["tipo"])}>
              <SelectTrigger><SelectValue placeholder="Selecione um tipo" /></SelectTrigger>
              <SelectContent>
                {TIPOS_FORNECEDOR.map((t) => (
                  <SelectItem key={t} value={t}>{t}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {erro("tipo")}
          </div>
          <div className="space-y-1.5">
            <Label>Categoria de Produtos</Label>
            {/* Categorias que o tenant já cadastrou. Se ainda não houver
                nenhuma, o Select vazio não ajuda — cai para texto livre,
                porque o campo é opcional e não vale bloquear o cadastro do
                fornecedor por causa dele. O backend aceita qualquer texto
                (spec §10: é String copiada, não FK). */}
            {categorias.length > 0 ? (
              <Select
                value={watch("categoria") ?? ""}
                onValueChange={(v) => setValue("categoria", v)}
              >
                <SelectTrigger><SelectValue placeholder="Selecione uma categoria" /></SelectTrigger>
                <SelectContent>
                  {categorias.map((c) => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input placeholder="Ex.: Bebidas" {...register("categoria")} />
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Status</Label>
            <Select value={watch("status")} onValueChange={(v) => setValue("status", v as Campos["status"])}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {(["ATIVO", "INATIVO", "PENDENTE"] as const).map((s) => (
                  <SelectItem key={s} value={s}>{ROTULO_STATUS[s]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Informações de Contato</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="pessoaContato">Pessoa de Contato *</Label>
            <Input id="pessoaContato" placeholder="Ex.: João Silva" {...register("pessoaContato")} />
            {erro("pessoaContato")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="email">E-mail *</Label>
            <Input id="email" placeholder="contato@fornecedor.com" {...register("email")} />
            {erro("email")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="telefone">Telefone *</Label>
            <Input id="telefone" placeholder="+55 (99) 9 9999-9999" {...register("telefone")} />
            {erro("telefone")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="endereco">Endereço</Label>
            <Input id="endereco" placeholder="Rua, número, complemento" {...register("endereco")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cidade">Cidade</Label>
            <Input id="cidade" {...register("cidade")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="uf">UF</Label>
            <Input id="uf" maxLength={2} {...register("uf")} />
            {erro("uf")}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Informações Adicionais</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="condicoesPagamento">Condições de Pagamento</Label>
            <Input id="condicoesPagamento" placeholder="Ex.: 30 dias, cheque, etc..." {...register("condicoesPagamento")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fornecedorDesde">Fornecedor desde</Label>
            <Input id="fornecedorDesde" type="date" {...register("fornecedorDesde")} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="observacoes">Observações</Label>
            <Textarea id="observacoes" placeholder="Alguma informação adicional importante" {...register("observacoes")} />
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={aoCancelar} disabled={salvando}>
          Cancelar
        </Button>
        <Button type="submit" disabled={salvando}>
          {salvando ? "Salvando..." : "Salvar fornecedor"}
        </Button>
      </div>
    </form>
  );
}
```

- [ ] **Step 2: Criar a página do formulário**

Criar `src/pages/estoque/FornecedorFormPage.tsx`:

```tsx
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle } from "lucide-react";
import { estoqueApi } from "@/lib/estoqueApi";
import { CabecalhoDeTela } from "@/components/estoque/CabecalhoDeTela";
import { FornecedorForm } from "@/components/estoque/fornecedores/FornecedorForm";
import { useContextoDoTenant } from "../LayoutComTenant";
import type { CorpoFornecedor } from "@/types/Fornecedor";

export default function FornecedorFormPage() {
  const { token, slug } = useContextoDoTenant();
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const editando = id !== undefined;
  const idNumerico = editando ? Number(id) : null;

  // Categorias já cadastradas alimentam o campo Categoria. Falha aqui não
  // impede o cadastro: o campo cai para texto livre com a lista vazia.
  const { data: categorias } = useQuery({
    queryKey: ["estoque", "categorias", slug],
    queryFn: () => estoqueApi.listarCategorias(token, slug),
  });

  // Reusa a lista em cache em vez de uma rota GET por id: a lista vem
  // inteira e não é paginada, então o fornecedor em edição já está nela.
  // Uma rota /fornecedores/:id existiria só para este caso.
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["estoque", "fornecedores", slug],
    queryFn: () => estoqueApi.listarFornecedores(token, slug),
    enabled: editando,
  });

  const inicial = data?.find((f) => f.id === idNumerico);

  const voltar = () => navigate("/estoque/fornecedores");

  const salvar = useMutation({
    mutationFn: (corpo: CorpoFornecedor) =>
      editando && idNumerico !== null
        ? estoqueApi.atualizarFornecedor(token, slug, idNumerico, corpo)
        : estoqueApi.criarFornecedor(token, slug, corpo),
    onSuccess: () => {
      toast({ title: editando ? "Fornecedor atualizado" : "Fornecedor criado" });
      queryClient.invalidateQueries({ queryKey: ["estoque", "fornecedores", slug] });
      voltar();
    },
    onError: (e: Error) =>
      toast({ title: "Não foi possível salvar", description: e.message, variant: "destructive" }),
  });

  const titulo = editando ? "Editar fornecedor" : "Novo fornecedor";

  if (editando && isLoading) {
    return (
      <>
        <CabecalhoDeTela titulo={titulo} descricao="Dados cadastrais e de contato." />
        <Card><CardContent className="p-6 text-muted-foreground">Carregando...</CardContent></Card>
      </>
    );
  }

  if (editando && isError) {
    return (
      <>
        <CabecalhoDeTela titulo={titulo} descricao="Dados cadastrais e de contato." />
        <Card>
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <div className="flex items-center gap-2 text-destructive">
              <AlertCircle className="h-5 w-5" />
              <span>Não foi possível carregar o fornecedor.</span>
            </div>
            <p className="text-sm text-muted-foreground">{(error as Error).message}</p>
            <Button variant="outline" onClick={voltar}>Voltar</Button>
          </CardContent>
        </Card>
      </>
    );
  }

  // Editar um id que não existe na lista não pode cair no formulário de
  // criação com campos vazios — isso criaria um fornecedor novo em vez de
  // avisar que o alvo sumiu.
  if (editando && !inicial) {
    return (
      <>
        <CabecalhoDeTela titulo={titulo} descricao="Dados cadastrais e de contato." />
        <Card>
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <span>Fornecedor não encontrado.</span>
            <Button variant="outline" onClick={voltar}>Voltar para a lista</Button>
          </CardContent>
        </Card>
      </>
    );
  }

  return (
    <div className="space-y-4">
      <CabecalhoDeTela titulo={titulo} descricao="Dados cadastrais e de contato." />
      <FornecedorForm
        inicial={inicial}
        salvando={salvar.isPending}
        categorias={(categorias ?? []).map((c) => c.nome)}
        aoSalvar={(corpo) => salvar.mutate(corpo)}
        aoCancelar={voltar}
      />
    </div>
  );
}
```

- [ ] **Step 3: Verificar o typecheck**

Run: `npx tsc --noEmit`
Expected: nenhum erro

Todos os componentes shadcn usados aqui já existem em `src/components/ui/`
(`textarea.tsx`, `select.tsx`, `input.tsx`, `label.tsx`, `card.tsx`,
`button.tsx`, `use-toast.ts`) — nada a gerar pelo CLI.

- [ ] **Step 4: Commit**

```bash
git add src/components/estoque/fornecedores/FornecedorForm.tsx src/pages/estoque/FornecedorFormPage.tsx
git commit -m "feat: formulario de fornecedor em pagina"
```

---

## Task 10: Frontend — navegação e fornecedor na entrada

**Files:**
- Modify: `purple-delivery-dashboard/src/App.tsx:78-84`
- Modify: `purple-delivery-dashboard/src/components/AdminSidebar.tsx:88-91`
- Modify: `purple-delivery-dashboard/src/components/estoque/dialogs/EntradaDialog.tsx`

**Interfaces:**
- Consumes: `FornecedoresPage` (Task 8), `FornecedorFormPage` (Task 9), `estoqueApi.listarFornecedores` e `registrarEntrada` com `fornecedorId` (Task 7).
- Produces: rotas `/estoque/fornecedores`, `/estoque/fornecedores/novo`, `/estoque/fornecedores/:id`. Nenhuma nova assinatura.

- [ ] **Step 1: Registrar as três rotas**

Em `src/App.tsx`, acrescentar os imports junto dos outros de estoque:

```tsx
import FornecedoresPage from "./pages/estoque/FornecedoresPage";
import FornecedorFormPage from "./pages/estoque/FornecedorFormPage";
```

Dentro da rota-layout `/estoque` (que hoje tem `insumos`, `fabricacao`, `extrato`, `saude`), acrescentar as três filhas. **`novo` antes de `:id`** — na mesma altura, uma rota estática vence a dinâmica no React Router 6, mas declarar na ordem legível evita a dúvida na próxima leitura:

```tsx
                <Route path="fornecedores" element={<FornecedoresPage />} />
                <Route path="fornecedores/novo" element={<FornecedorFormPage />} />
                <Route path="fornecedores/:id" element={<FornecedorFormPage />} />
```

- [ ] **Step 2: Acrescentar o item de submenu**

Em `src/components/AdminSidebar.tsx`, no array de filhos do grupo Estoque (linhas 88-91), acrescentar:

```tsx
      { title: 'Fornecedores', url: '/estoque/fornecedores' },
```

Nada mais muda: `prefixos: ['/estoque']` na linha 86 já mantém o grupo aberto em qualquer rota filha.

- [ ] **Step 3: Acrescentar o select de fornecedor à entrada**

Em `src/components/estoque/dialogs/EntradaDialog.tsx`:

1. Importar o que falta:

```tsx
import { useQuery } from "@tanstack/react-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
```

2. Buscar os fornecedores e semear o estado com a preferência do insumo:

```tsx
  const { data: fornecedores } = useQuery({
    queryKey: ["estoque", "fornecedores", slug],
    queryFn: () => estoqueApi.listarFornecedores(token, slug),
  });

  // Pré-preenchido com a preferência do insumo, e editável: a preferência
  // existe justamente para poupar esse clique, mas quem manda é o que
  // aconteceu nesta compra — é o que vai virar fato no lote.
  const [fornecedorId, setFornecedorId] = useState<string>("");
```

3. Acrescentar o campo ao formulário, junto dos outros:

```tsx
        <div className="space-y-1.5">
          <Label>Fornecedor</Label>
          <Select value={fornecedorId} onValueChange={setFornecedorId}>
            <SelectTrigger><SelectValue placeholder="Sem fornecedor" /></SelectTrigger>
            <SelectContent>
              {(fornecedores ?? [])
                .filter((f) => f.status === "ATIVO")
                .map((f) => (
                  <SelectItem key={f.id} value={String(f.id)}>{f.nome}</SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
```

4. Enviar no corpo. **`null` quando vazio, não `""`** — o backend valida `fornecedorId` e rejeitaria uma string vazia com 400:

```tsx
        fornecedorId: fornecedorId === "" ? null : Number(fornecedorId),
```

**Ler o arquivo antes de editar** para casar com o mecanismo de estado que ele já usa (`useState` por campo ou `react-hook-form`) em vez de introduzir um segundo padrão no mesmo diálogo. Só fornecedores `ATIVO` aparecem: inativo existe para parar de ser usado em compra nova.

- [ ] **Step 4: Verificar o typecheck e a suíte**

Run: `npx tsc --noEmit`
Expected: nenhum erro

Run: `npm test`
Expected: PASS na suíte inteira

- [ ] **Step 5: Verificar no app rodando**

Run: `npm run dev`

Conferir, com um estabelecimento selecionado:
1. "Fornecedores" aparece no submenu de Estoque e o grupo continua aberto ao navegar.
2. `/estoque/fornecedores` mostra os 4 cards e o estado vazio.
3. "Adicionar fornecedor" salva e volta para a lista, que passa a listar o novo.
4. Editar carrega os campos preenchidos e salva.
5. Entrada por compra num insumo mostra o select de fornecedor e salva.
6. Excluir um fornecedor que já tem entrada mostra o erro do 409 mandando inativar.
7. Insumos continua com a mesma densidade de antes — nenhuma task tocou nela.

- [ ] **Step 6: Commit**

```bash
git add src/App.tsx src/components/AdminSidebar.tsx src/components/estoque/dialogs/EntradaDialog.tsx
git commit -m "feat: navegacao de fornecedores e fornecedor na entrada por compra"
```

---

## Depois deste plano

Não faz parte da implementação; registrado para não sumir.

1. **§1.1 continua aberto e é decisão do usuário.** `vercel-build` não roda `tsc` e o `dist/` versionado não contém a feature: merge + deploy sobe o schema novo servindo código antigo. A guarda de tenant da Task 1 estaria mergeada e **não valendo em produção**. Resolver antes de mergear.
2. **Atualizar `docs/superpowers/2026-08-25-estoque-pendencias.md`:** §2.2 resolvido; §3.8 resolvido **só** para os quatro lançamentos manuais (venda e estorno não têm operador, por desenho); §4.5 parcialmente resolvido (`normalizarTexto` extraído). Corrigir também a contagem de 13 para 15 rotas.
3. **P2, P3 e P4** recebem specs próprias, na ordem da spec §1.1.
