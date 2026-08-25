# Estoque por Insumo e Ficha Técnica — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Controle de estoque multi-tenant no nível de insumo, onde a venda consome insumos via ficha técnica e todo movimento é registrado num razão imutável cuja integridade é verificável.

**Architecture:** Razão append-only (`StockMovement`) + saldo materializado (`Stock`), ligados pela invariante `SUM(razão) == saldo`. O razão é protegido por trigger no Postgres que bloqueia `UPDATE`/`DELETE`. A baixa acontece na criação do pedido, dentro de `$transaction`. Venda nunca é bloqueada por falta — o saldo vai a negativo e alerta.

**Tech Stack:** TypeScript (CommonJS, strict), Express 4, Prisma 5.17, PostgreSQL 16 (docker-compose), Vitest (a ser instalado), `Prisma.Decimal` (decimal.js) para toda aritmética de estoque.

**Spec:** `docs/superpowers/specs/2026-08-25-estoque-ficha-tecnica-design.md`

## Global Constraints

- **Nunca `Float` no subsistema de estoque.** Toda quantidade e custo é `Decimal @db.Decimal(18, 6)` no Prisma e `Prisma.Decimal` em TypeScript. Nunca converter para `number` em cálculo — só na serialização da resposta HTTP.
- **`StockMovement` é append-only.** Nenhum código pode emitir `UPDATE` ou `DELETE` nessa tabela. Correção de erro é contra-movimento.
- **`quantidade` sempre com sinal**: negativo = saída, positivo = entrada. A invariante depende disso.
- **Convenção de nomes:** `tenantId` (padrão dos modelos recentes), não `id_tenant`.
- **Movimentos escritos em ordem crescente de `insumoId`** — prevenção de deadlock.
- **Banco de testes é `foxdelivery_test`**, separado do dev `foxdelivery`. Nenhum teste roda contra o banco de desenvolvimento.
- Todo commit em português, prefixo `feat:`, `test:`, `fix:` ou `chore:`.

---

### Task 1: Infraestrutura de testes

O projeto não tem nenhum teste nem runner. Esta task existe porque todas as seguintes dependem dela.

**Files:**
- Create: `vitest.config.ts`
- Create: `src/test/globalSetup.ts`
- Create: `src/test/db.ts`
- Create: `src/test/smoke.test.ts`
- Modify: `package.json` (scripts + devDependencies)

**Interfaces:**
- Consumes: nada
- Produces: `npm test`; `src/test/db.ts` exporta `prismaTest: PrismaClient` e `limparEstoque(): Promise<void>`, usados por todas as tasks com teste de integração.

- [ ] **Step 1: Criar o banco de testes**

O container `foxdelivery-postgres` já roda via `docker compose up -d`. Postgres não tem `CREATE DATABASE IF NOT EXISTS`, então isto é idempotente na marra:

```bash
docker exec foxdelivery-postgres psql -U foxdelivery -d postgres \
  -c "SELECT 'CREATE DATABASE foxdelivery_test' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'foxdelivery_test')\gexec"
```

Verificar: `docker exec foxdelivery-postgres psql -U foxdelivery -l | grep foxdelivery_test`

- [ ] **Step 2: Instalar Vitest**

```bash
npm install -D vitest@^2.1.0
```

- [ ] **Step 3: Criar `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export const TEST_DATABASE_URL =
  "postgresql://foxdelivery:foxdelivery_dev@localhost:5432/foxdelivery_test?schema=public";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    globalSetup: ["src/test/globalSetup.ts"],
    // Testes de integração compartilham um banco. Rodar arquivos em
    // paralelo faria um truncar a tabela enquanto o outro lê.
    fileParallelism: false,
    testTimeout: 30000,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
    },
  },
});
```

- [ ] **Step 4: Criar `src/test/globalSetup.ts`**

Aplica as migrations no banco de teste antes da suíte rodar.

```ts
import { execSync } from "child_process";
import { TEST_DATABASE_URL } from "../../vitest.config";

export default function setup() {
  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "inherit",
  });
}
```

- [ ] **Step 5: Criar `src/test/db.ts`**

```ts
import { PrismaClient } from "@prisma/client";

export const prismaTest = new PrismaClient();

/**
 * Zera as tabelas de estoque entre testes.
 * TRUNCATE ... CASCADE contorna as FKs e reinicia os IDs, o que mantém
 * as asserções previsíveis. Não toca em tabelas fora do subsistema.
 */
export async function limparEstoque(): Promise<void> {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "Stock", "FichaTecnicaItem", "FichaTecnica", "Insumo" RESTART IDENTITY CASCADE`
  );
}
```

- [ ] **Step 6: Adicionar scripts ao `package.json`**

Dentro de `"scripts"`, junto dos existentes:

```json
"test": "vitest run",
"test:watch": "vitest"
```

- [ ] **Step 7: Escrever o teste de fumaça**

`src/test/smoke.test.ts` — prova que o runner funciona e que está falando com o banco **de teste**, não com o de dev. Essa segunda asserção é o ponto: um erro de configuração aqui destruiria dados de desenvolvimento nas tasks seguintes.

```ts
import { describe, it, expect } from "vitest";
import { prismaTest } from "./db";

describe("infraestrutura de testes", () => {
  it("conecta no banco de TESTE, não no de desenvolvimento", async () => {
    const [{ current_database }] = await prismaTest.$queryRawUnsafe<
      { current_database: string }[]
    >("SELECT current_database()");
    expect(current_database).toBe("foxdelivery_test");
  });
});
```

- [ ] **Step 8: Rodar e verificar que passa**

Run: `npm test`
Expected: 1 teste passa. Se falhar com `current_database` = `foxdelivery`, o `env.DATABASE_URL` do `vitest.config.ts` não está sendo aplicado — **parar e corrigir antes de seguir**, ou as próximas tasks truncam o banco de dev.

- [ ] **Step 9: Commit**

```bash
git add vitest.config.ts src/test package.json package-lock.json
git commit -m "chore: infraestrutura de testes com vitest e banco de teste isolado"
```

---

### Task 2: Schema, migration e trigger append-only

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/<timestamp>_estoque_insumo_ficha_tecnica/migration.sql` (gerado, depois editado)
- Create: `src/services/estoque/appendOnly.test.ts`

**Interfaces:**
- Consumes: `src/test/db.ts` da Task 1
- Produces: modelos `Insumo`, `FichaTecnica`, `FichaTecnicaItem`, `Stock`, `StockMovement` e o enum `TipoMovimento` no client do Prisma.

- [ ] **Step 1: Adicionar os modelos ao `prisma/schema.prisma`**

Colar ao final do arquivo:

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
  unidadeBase   String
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
  quantidade    Decimal       @db.Decimal(18, 6)
  custoUnitario Decimal       @db.Decimal(18, 6)
  saldoApos     Decimal       @db.Decimal(18, 6)
  order         Order?        @relation(fields: [orderId], references: [id])
  orderId       Int?
  motivo        String?
  userTenantId  Int?
  created_at    DateTime      @default(now())

  @@unique([orderId, insumoId, tipo])
  @@index([tenantId, insumoId, created_at])
}
```

- [ ] **Step 2: Adicionar as back-relations nos modelos existentes**

Prisma exige o campo inverso; sem isto `prisma validate` falha. Nenhuma coluna nova nas tabelas existentes.

Em `model Tenant`, adicionar quatro linhas junto das outras relações:

```prisma
  insumos        Insumo[]
  fichasTecnicas FichaTecnica[]
  stocks         Stock[]
  stockMovements StockMovement[]
```

Em `model Product`:

```prisma
  fichaTecnica   FichaTecnica?
```

Em `model Order`:

```prisma
  stockMovements StockMovement[]
```

- [ ] **Step 3: Validar o schema**

Run: `npx prisma validate`
Expected: `The schema at prisma/schema.prisma is valid`. Se acusar relação faltando, o Step 2 ficou incompleto.

- [ ] **Step 4: Gerar a migration sem aplicar**

```bash
npx prisma migrate dev --name estoque_insumo_ficha_tecnica --create-only
```

Isso cria `prisma/migrations/<timestamp>_estoque_insumo_ficha_tecnica/migration.sql` com as tabelas, mas ainda não aplica.

- [ ] **Step 5: Acrescentar o trigger append-only ao SQL gerado**

Prisma não modela triggers. Abrir o `migration.sql` recém-criado e **acrescentar ao final**:

```sql
-- O razão de estoque é imutável. Correção de lançamento se faz com
-- contra-movimento, nunca reescrevendo o histórico. Sem esta trava a
-- invariante SUM(razão) == saldo não garante nada, porque o razão
-- poderia ser reescrito para casar com um saldo errado.
CREATE OR REPLACE FUNCTION stock_movement_imutavel() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'StockMovement e append-only: % bloqueado', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_movement_append_only
  BEFORE UPDATE OR DELETE ON "StockMovement"
  FOR EACH ROW EXECUTE FUNCTION stock_movement_imutavel();
```

- [ ] **Step 6: Aplicar a migration e gerar o client**

```bash
npx prisma migrate dev
npx prisma generate
```

- [ ] **Step 7: Escrever o teste que prova a imutabilidade**

`src/services/estoque/appendOnly.test.ts`. Este teste é a razão de existir da Task — sem ele, nada garante que o trigger foi de fato para a migration.

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";

async function criarTenantEInsumo() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" },
    update: {},
    create: {
      slug: "test-estoque",
      nome: "Test Estoque",
      main_color: "#000000",
      OnClose: false,
    },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { tenant, insumo };
}

describe("StockMovement é append-only", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("recusa UPDATE", async () => {
    const { tenant, insumo } = await criarTenantEInsumo();
    const mov = await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "ENTRADA_COMPRA",
        quantidade: new Prisma.Decimal(100),
        custoUnitario: new Prisma.Decimal("0.05"),
        saldoApos: new Prisma.Decimal(100),
      },
    });

    await expect(
      prismaTest.stockMovement.update({
        where: { id: mov.id },
        data: { quantidade: new Prisma.Decimal(999) },
      })
    ).rejects.toThrow(/append-only/i);
  });

  it("recusa DELETE", async () => {
    const { tenant, insumo } = await criarTenantEInsumo();
    const mov = await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "PERDA",
        quantidade: new Prisma.Decimal(-10),
        custoUnitario: new Prisma.Decimal("0.05"),
        saldoApos: new Prisma.Decimal(90),
        motivo: "vencido",
      },
    });

    await expect(
      prismaTest.stockMovement.delete({ where: { id: mov.id } })
    ).rejects.toThrow(/append-only/i);
  });

  it("aceita INSERT normalmente", async () => {
    const { tenant, insumo } = await criarTenantEInsumo();
    const mov = await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "SAIDA_VENDA",
        quantidade: new Prisma.Decimal(-400),
        custoUnitario: new Prisma.Decimal("0.042"),
        saldoApos: new Prisma.Decimal(-400),
      },
    });
    expect(mov.id).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 8: Rodar os testes**

Run: `npm test`
Expected: os 3 testes de append-only passam, junto com o smoke da Task 1.

- [ ] **Step 9: Commit**

```bash
git add prisma/schema.prisma prisma/migrations src/services/estoque/appendOnly.test.ts
git commit -m "feat: schema de estoque com razao append-only protegido por trigger"
```

---

### Task 3: Explosão de ficha técnica (funções puras)

O núcleo da lógica de negócio. Zero banco — é aqui que a maior parte dos bugs de cálculo aparece, e testar sem fixture torna o ciclo instantâneo.

**Files:**
- Create: `src/services/estoque/types.ts`
- Create: `src/services/estoque/explodirFicha.ts`
- Create: `src/services/estoque/explodirFicha.test.ts`

**Interfaces:**
- Consumes: `Prisma.Decimal` do client gerado na Task 2
- Produces:
  - `type ItemConsumo = { productId: number; quantidade: number }`
  - `type FichaResolvida = { productId: number; itens: { insumoId: number; quantidade: Prisma.Decimal }[] }`
  - `type CartItemLike = { product: { id: number; selectedComplements?: { product: { id: number } }[] }; qt: number }`
  - `consumoDoCarrinho(cart: CartItemLike[]): ItemConsumo[]`
  - `explodirFicha(itens: ItemConsumo[], fichas: Map<number, FichaResolvida>): Map<number, Prisma.Decimal>`

- [ ] **Step 1: Criar `src/services/estoque/types.ts`**

```ts
import { Prisma } from "@prisma/client";

export type ItemConsumo = {
  productId: number;
  quantidade: number;
};

export type FichaResolvida = {
  productId: number;
  itens: { insumoId: number; quantidade: Prisma.Decimal }[];
};

/**
 * Forma mínima de um item de carrinho que interessa ao estoque.
 * Espelha a `CartItem` de orderController.ts sem acoplar a ela.
 */
export type CartItemLike = {
  product: {
    id: number;
    selectedComplements?: { product: { id: number } }[];
  };
  qt: number;
};
```

- [ ] **Step 2: Escrever os testes que falham**

`src/services/estoque/explodirFicha.test.ts`. Note o terceiro caso — adicional multiplica pela quantidade do item, e cai no mesmo insumo do produto base. É exatamente o caso que produziria dois movimentos no mesmo insumo se não fosse agregado.

```ts
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { explodirFicha, consumoDoCarrinho } from "./explodirFicha";
import type { FichaResolvida } from "./types";

const D = (n: string | number) => new Prisma.Decimal(n);

// Produto 1 = Pizza Calabresa: 200g queijo (insumo 10), 1un caixa (insumo 20)
// Produto 2 = Queijo Extra:     50g queijo (insumo 10)
const fichas = new Map<number, FichaResolvida>([
  [1, { productId: 1, itens: [
        { insumoId: 10, quantidade: D(200) },
        { insumoId: 20, quantidade: D(1) }] }],
  [2, { productId: 2, itens: [{ insumoId: 10, quantidade: D(50) }] }],
]);

describe("explodirFicha", () => {
  it("multiplica a ficha pela quantidade", () => {
    const r = explodirFicha([{ productId: 1, quantidade: 2 }], fichas);
    expect(r.get(10)!.toString()).toBe("400");
    expect(r.get(20)!.toString()).toBe("2");
  });

  it("agrega o mesmo insumo vindo de produtos diferentes", () => {
    const r = explodirFicha(
      [{ productId: 1, quantidade: 2 }, { productId: 2, quantidade: 1 }],
      fichas
    );
    // 2 pizzas = 400g, 1 queijo extra = 50g => UM movimento de 450
    expect(r.get(10)!.toString()).toBe("450");
    expect(r.size).toBe(2);
  });

  it("ignora produto sem ficha cadastrada", () => {
    const r = explodirFicha([{ productId: 99, quantidade: 5 }], fichas);
    expect(r.size).toBe(0);
  });

  it("mantém precisão decimal, sem erro de ponto flutuante", () => {
    const f = new Map<number, FichaResolvida>([
      [1, { productId: 1, itens: [{ insumoId: 10, quantidade: D("0.1") }] }],
    ]);
    const r = explodirFicha([{ productId: 1, quantidade: 3 }], f);
    expect(r.get(10)!.toString()).toBe("0.3"); // 0.1*3 em Float daria 0.30000000000000004
  });

  it("retorna vazio para carrinho vazio", () => {
    expect(explodirFicha([], fichas).size).toBe(0);
  });
});

describe("consumoDoCarrinho", () => {
  it("converte itens simples", () => {
    const r = consumoDoCarrinho([{ product: { id: 1 }, qt: 2 }]);
    expect(r).toEqual([{ productId: 1, quantidade: 2 }]);
  });

  it("adicional multiplica pela quantidade do item", () => {
    // 2 pizzas COM queijo extra = 2 queijos extras, não 1
    const r = consumoDoCarrinho([
      { product: { id: 1, selectedComplements: [{ product: { id: 2 } }] }, qt: 2 },
    ]);
    expect(r).toEqual([
      { productId: 1, quantidade: 2 },
      { productId: 2, quantidade: 2 },
    ]);
  });

  it("lida com múltiplos adicionais no mesmo item", () => {
    const r = consumoDoCarrinho([
      { product: { id: 1, selectedComplements: [
          { product: { id: 2 } }, { product: { id: 3 } }] }, qt: 3 },
    ]);
    expect(r).toEqual([
      { productId: 1, quantidade: 3 },
      { productId: 2, quantidade: 3 },
      { productId: 3, quantidade: 3 },
    ]);
  });
});
```

- [ ] **Step 3: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/explodirFicha.test.ts`
Expected: FAIL — `Failed to resolve import "./explodirFicha"`.

- [ ] **Step 4: Implementar**

`src/services/estoque/explodirFicha.ts`:

```ts
import { Prisma } from "@prisma/client";
import type { CartItemLike, FichaResolvida, ItemConsumo } from "./types";

/**
 * Achata o carrinho em produtos consumidos. Um adicional é um Product
 * como qualquer outro — e é consumido tantas vezes quanto o item que o
 * carrega: 2 pizzas com bacon extra consomem 2 porções de bacon.
 */
export function consumoDoCarrinho(cart: CartItemLike[]): ItemConsumo[] {
  const out: ItemConsumo[] = [];
  for (const item of cart) {
    out.push({ productId: item.product.id, quantidade: item.qt });
    for (const c of item.product.selectedComplements ?? []) {
      out.push({ productId: c.product.id, quantidade: item.qt });
    }
  }
  return out;
}

/**
 * Converte produtos vendidos em consumo de insumo.
 *
 * Explosão de UM nível: a ficha de um produto lista insumos, e para aí.
 * Não desce recursivamente até a folha — vender pizza consome "massa",
 * não farinha. A ficha da massa pertence ao evento de PRODUCAO.
 *
 * Agrega antes de retornar: dois produtos que usam o mesmo insumo viram
 * uma entrada só no mapa. Isso é o que permite ao chamador escrever um
 * único movimento por insumo, sem que o segundo write precise enxergar
 * o saldo deixado pelo primeiro.
 */
export function explodirFicha(
  itens: ItemConsumo[],
  fichas: Map<number, FichaResolvida>
): Map<number, Prisma.Decimal> {
  const consumo = new Map<number, Prisma.Decimal>();

  for (const item of itens) {
    const ficha = fichas.get(item.productId);
    if (!ficha) continue; // produto sem ficha não movimenta estoque

    for (const linha of ficha.itens) {
      const total = linha.quantidade.mul(item.quantidade);
      const atual = consumo.get(linha.insumoId);
      consumo.set(linha.insumoId, atual ? atual.add(total) : total);
    }
  }

  return consumo;
}
```

- [ ] **Step 5: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/explodirFicha.test.ts`
Expected: PASS — 8 testes.

- [ ] **Step 6: Commit**

```bash
git add src/services/estoque/types.ts src/services/estoque/explodirFicha.ts src/services/estoque/explodirFicha.test.ts
git commit -m "feat: explosao de ficha tecnica e achatamento do carrinho"
```

---

### Task 4: Custo médio ponderado (função pura)

**Files:**
- Create: `src/services/estoque/custoMedio.ts`
- Create: `src/services/estoque/custoMedio.test.ts`

**Interfaces:**
- Consumes: `Prisma.Decimal`
- Produces: `calcularCustoMedio(saldoAtual, custoMedioAtual, qtdEntrada, custoEntrada): Prisma.Decimal` — todos os quatro parâmetros e o retorno são `Prisma.Decimal`.

- [ ] **Step 1: Escrever os testes que falham**

`src/services/estoque/custoMedio.test.ts`. O segundo e terceiro casos são o motivo desta função existir separada: com saldo negativo — estado esperado neste sistema, já que a venda nunca é bloqueada — a média ponderada produz lixo.

```ts
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { calcularCustoMedio } from "./custoMedio";

const D = (n: string | number) => new Prisma.Decimal(n);

describe("calcularCustoMedio", () => {
  it("pondera saldo existente com a entrada nova", () => {
    // 15.000g a R$0,042 + 5.000g a R$0,050 => R$0,044
    const r = calcularCustoMedio(D(15000), D("0.042"), D(5000), D("0.050"));
    expect(r.toFixed(6)).toBe("0.044000");
  });

  it("com saldo ZERO, adota o custo da entrada", () => {
    const r = calcularCustoMedio(D(0), D("0.042"), D(1000), D("0.060"));
    expect(r.toFixed(6)).toBe("0.060000");
  });

  it("com saldo NEGATIVO, adota o custo da entrada e não pondera", () => {
    // A ponderação daria (-100*0.042 + 500*0.050)/400 = R$0,0520 — errado.
    // Saldo negativo significa que já vendemos o que não tínhamos; o
    // custo anterior não descreve nada de físico. Recomeça limpo.
    const r = calcularCustoMedio(D(-100), D("0.042"), D(500), D("0.050"));
    expect(r.toFixed(6)).toBe("0.050000");
  });

  it("com saldo exatamente compensando a entrada, não divide por zero", () => {
    const r = calcularCustoMedio(D(-500), D("0.042"), D(500), D("0.050"));
    expect(r.toFixed(6)).toBe("0.050000");
  });

  it("mantém precisão sem erro de ponto flutuante", () => {
    const r = calcularCustoMedio(D(1), D("0.1"), D(2), D("0.2"));
    // (1*0.1 + 2*0.2)/3 = 0.5/3
    expect(r.toFixed(6)).toBe("0.166667");
  });
});
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/custoMedio.test.ts`
Expected: FAIL — `Failed to resolve import "./custoMedio"`.

- [ ] **Step 3: Implementar**

`src/services/estoque/custoMedio.ts`:

```ts
import { Prisma } from "@prisma/client";

/**
 * Custo médio ponderado, recalculado a cada ENTRADA.
 * Saída consome ao custo vigente e não altera a média.
 *
 *   novoMedio = (saldo * medio + qtdEntrada * custoEntrada)
 *               / (saldo + qtdEntrada)
 *
 * Guarda de saldo não-positivo: se o saldo é zero ou negativo, a
 * ponderação acima não tem sentido — não existe estoque físico anterior
 * cujo custo médio pese. Pior, com saldo negativo o denominador pode
 * encolher ou zerar e produzir um custo absurdo que envenena o CMV de
 * todos os relatórios seguintes. Nesse caso o custo da entrada passa a
 * ser a média, sem ponderação.
 */
export function calcularCustoMedio(
  saldoAtual: Prisma.Decimal,
  custoMedioAtual: Prisma.Decimal,
  qtdEntrada: Prisma.Decimal,
  custoEntrada: Prisma.Decimal
): Prisma.Decimal {
  if (saldoAtual.lessThanOrEqualTo(0)) {
    return custoEntrada;
  }

  const denominador = saldoAtual.add(qtdEntrada);
  if (denominador.isZero()) {
    return custoEntrada;
  }

  return saldoAtual
    .mul(custoMedioAtual)
    .add(qtdEntrada.mul(custoEntrada))
    .div(denominador);
}
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/custoMedio.test.ts`
Expected: PASS — 5 testes.

- [ ] **Step 5: Commit**

```bash
git add src/services/estoque/custoMedio.ts src/services/estoque/custoMedio.test.ts
git commit -m "feat: custo medio ponderado com guarda para saldo nao-positivo"
```

---

### Task 5: `aplicarMovimentos` — a escrita transacional

O coração da garantia. Recebe movimentos já agregados e escreve razão + saldo atomicamente.

**Files:**
- Create: `src/services/estoque/aplicarMovimentos.ts`
- Create: `src/services/estoque/aplicarMovimentos.test.ts`

**Interfaces:**
- Consumes: `calcularCustoMedio` (Task 4), modelos da Task 2
- Produces:
  - `type MovimentoInput = { insumoId: number; quantidade: Prisma.Decimal; tipo: TipoMovimento; custoUnitario?: Prisma.Decimal }`
  - `type OrigemMovimento = { tenantId: number; orderId?: number; userTenantId?: number; motivo?: string }`
  - `aplicarMovimentos(tx: Prisma.TransactionClient, movimentos: MovimentoInput[], origem: OrigemMovimento): Promise<void>`

- [ ] **Step 1: Escrever os testes que falham**

`src/services/estoque/aplicarMovimentos.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";

const D = (n: string | number) => new Prisma.Decimal(n);

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" },
    update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { tenantId: tenant.id, queijoId: queijo.id };
}

describe("aplicarMovimentos", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("cria o saldo na primeira entrada e grava o razão", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
        { tenantId })
    );

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("1000");
    expect(saldo!.custoMedio.toFixed(2)).toBe("0.05");

    const movs = await prismaTest.stockMovement.findMany();
    expect(movs).toHaveLength(1);
    expect(movs[0].saldoApos.toString()).toBe("1000");
  });

  it("saída leva o saldo a NEGATIVO sem lançar erro", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
        { tenantId })
    );

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("-400");
  });

  it("saída NÃO altera o custo médio", async () => {
    const { tenantId, queijoId } = await cenario();
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
        { tenantId }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(-200), tipo: "SAIDA_VENDA" }],
        { tenantId }));

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("800");
    expect(saldo!.custoMedio.toFixed(2)).toBe("0.05");
  });

  it("rollback da transação não deixa movimento órfão", async () => {
    const { tenantId, queijoId } = await cenario();

    await expect(
      prismaTest.$transaction(async (tx) => {
        await aplicarMovimentos(tx,
          [{ insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
          { tenantId });
        throw new Error("aborta de propósito");
      })
    ).rejects.toThrow("aborta de propósito");

    expect(await prismaTest.stockMovement.count()).toBe(0);
    expect(await prismaTest.stock.count()).toBe(0);
  });

  it("recusa o segundo estorno do mesmo pedido (constraint única)", async () => {
    const { tenantId, queijoId } = await cenario();
    const order = await criarPedidoMinimo(tenantId);

    const estornar = () =>
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx,
          [{ insumoId: queijoId, quantidade: D(400), tipo: "ESTORNO_CANCELAMENTO", custoUnitario: D("0.05") }],
          { tenantId, orderId: order.id }));

    await estornar();
    await expect(estornar()).rejects.toThrow(); // viola @@unique([orderId, insumoId, tipo])

    expect(await prismaTest.stockMovement.count()).toBe(1);
  });

  it("escreve em ordem crescente de insumoId", async () => {
    const { tenantId, queijoId } = await cenario();
    const outro = await prismaTest.insumo.create({
      data: { tenantId, nome: "Caixa", unidadeBase: "un" },
    });

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [
        { insumoId: outro.id,  quantidade: D(-1),   tipo: "SAIDA_VENDA" },
        { insumoId: queijoId,  quantidade: D(-400), tipo: "SAIDA_VENDA" },
      ], { tenantId }));

    const movs = await prismaTest.stockMovement.findMany({ orderBy: { id: "asc" } });
    expect(movs.map((m) => m.insumoId)).toEqual(
      [queijoId, outro.id].sort((a, b) => a - b)
    );
  });
});

/** Pedido mínimo válido, só para ter um orderId real para a FK. */
async function criarPedidoMinimo(tenantId: number) {
  const fp = await prismaTest.formasPagamento.create({
    data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId },
  });
  return prismaTest.order.create({
    data: {
      id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
      shippingPrice: 0, preco: 10, subtotal: 10,
      status: "preparing", origem: "DELIVERY", tempo_estimado: 30,
    },
  });
}
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/aplicarMovimentos.test.ts`
Expected: FAIL — módulo não encontrado.

- [ ] **Step 3: Implementar**

`src/services/estoque/aplicarMovimentos.ts`:

```ts
import { Prisma, TipoMovimento } from "@prisma/client";
import { calcularCustoMedio } from "./custoMedio";

export type MovimentoInput = {
  insumoId: number;
  quantidade: Prisma.Decimal; // COM SINAL: negativo = saída
  tipo: TipoMovimento;
  custoUnitario?: Prisma.Decimal; // obrigatório em entradas
};

export type OrigemMovimento = {
  tenantId: number;
  orderId?: number;
  userTenantId?: number;
  motivo?: string;
};

const ZERO = new Prisma.Decimal(0);

/**
 * Grava movimentos no razão e atualiza o saldo materializado, na mesma
 * transação. Precisa receber os movimentos JÁ AGREGADOS por insumo —
 * ver explodirFicha. Dois movimentos do mesmo insumo nesta lista fariam
 * o segundo calcular saldoApos a partir de um saldo desatualizado.
 *
 * Nunca bloqueia por falta: saldo negativo é estado válido, sinalizado
 * pelo endpoint de alertas.
 */
export async function aplicarMovimentos(
  tx: Prisma.TransactionClient,
  movimentos: MovimentoInput[],
  origem: OrigemMovimento
): Promise<void> {
  // Ordem determinística evita deadlock quando dois pedidos concorrentes
  // tocam os mesmos insumos em ordens diferentes.
  const ordenados = [...movimentos].sort((a, b) => a.insumoId - b.insumoId);

  for (const mov of ordenados) {
    const saldoAtual = await tx.stock.findUnique({
      where: { insumoId: mov.insumoId },
    });

    const quantidadeAnterior = saldoAtual?.quantidade ?? ZERO;
    const custoMedioAnterior = saldoAtual?.custoMedio ?? ZERO;
    const novaQuantidade = quantidadeAnterior.add(mov.quantidade);

    const ehEntrada = mov.quantidade.greaterThan(0);
    const custoUnitario = mov.custoUnitario ?? custoMedioAnterior;

    const novoCustoMedio = ehEntrada
      ? calcularCustoMedio(
          quantidadeAnterior,
          custoMedioAnterior,
          mov.quantidade,
          custoUnitario
        )
      : custoMedioAnterior; // saída consome ao custo vigente, não o altera

    await tx.stock.upsert({
      where: { insumoId: mov.insumoId },
      create: {
        tenantId: origem.tenantId,
        insumoId: mov.insumoId,
        quantidade: novaQuantidade,
        custoMedio: novoCustoMedio,
      },
      update: {
        quantidade: novaQuantidade,
        custoMedio: novoCustoMedio,
      },
    });

    await tx.stockMovement.create({
      data: {
        tenantId: origem.tenantId,
        insumoId: mov.insumoId,
        tipo: mov.tipo,
        quantidade: mov.quantidade,
        custoUnitario,
        saldoApos: novaQuantidade,
        orderId: origem.orderId,
        motivo: origem.motivo,
        userTenantId: origem.userTenantId,
      },
    });
  }
}
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/aplicarMovimentos.test.ts`
Expected: PASS — 6 testes.

- [ ] **Step 5: Commit**

```bash
git add src/services/estoque/aplicarMovimentos.ts src/services/estoque/aplicarMovimentos.test.ts
git commit -m "feat: aplicarMovimentos grava razao e saldo atomicamente"
```

---

### Task 6: Baixa de estoque na criação do pedido

Torna `createOrder` transacional e pluga a baixa. Esta é a task de maior risco do plano — mexe no caminho mais quente do sistema.

**Files:**
- Create: `src/services/estoque/carregarFichas.ts`
- Modify: `src/controllers/orderController.ts` (`createOrder`, ~linhas 243-560)
- Create: `src/controllers/orderController.estoque.test.ts`

**Interfaces:**
- Consumes: `consumoDoCarrinho`, `explodirFicha` (Task 3), `aplicarMovimentos` (Task 5)
- Produces: `carregarFichas(tenantId: number, productIds: number[]): Promise<Map<number, FichaResolvida>>`

- [ ] **Step 1: Implementar `carregarFichas`**

`src/services/estoque/carregarFichas.ts`:

```ts
import { prisma } from "../../lib/prisma";
import type { FichaResolvida } from "./types";

/**
 * Carrega as fichas dos produtos vendidos. Chamado FORA da transação —
 * a transação do Prisma expira em 5s e não deve ficar aberta durante
 * I/O que não precisa de atomicidade.
 */
export async function carregarFichas(
  tenantId: number,
  productIds: number[]
): Promise<Map<number, FichaResolvida>> {
  if (productIds.length === 0) return new Map();

  const fichas = await prisma.fichaTecnica.findMany({
    where: { tenantId, productId: { in: productIds } },
    include: { itens: true },
  });

  return new Map(
    fichas
      .filter((f) => f.productId !== null)
      .map((f) => [
        f.productId!,
        {
          productId: f.productId!,
          itens: f.itens.map((i) => ({
            insumoId: i.insumoId,
            quantidade: i.quantidade,
          })),
        },
      ])
  );
}
```

- [ ] **Step 2: Escrever o teste de integração que falha**

`src/controllers/orderController.estoque.test.ts`. Testa o serviço no formato em que `createOrder` vai usá-lo, incluindo o comportamento sob rollback.

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { consumoDoCarrinho, explodirFicha } from "../services/estoque/explodirFicha";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
import type { FichaResolvida } from "../services/estoque/types";

const D = (n: string | number) => new Prisma.Decimal(n);

describe("baixa de estoque na criação do pedido", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("um pedido com 2 pizzas + queijo extra gera UM movimento de queijo", async () => {
    const { tenantId, queijoId, pizzaId, extraId, fichas } = await montarCardapio();

    const cart = [{
      product: { id: pizzaId, selectedComplements: [{ product: { id: extraId } }] },
      qt: 2,
    }];
    const consumo = explodirFicha(consumoDoCarrinho(cart), fichas);

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [...consumo].map(([insumoId, quantidade]) => ({
          insumoId, quantidade: quantidade.negated(), tipo: "SAIDA_VENDA" as const,
        })),
        { tenantId }));

    const movsQueijo = await prismaTest.stockMovement.findMany({
      where: { insumoId: queijoId },
    });
    expect(movsQueijo).toHaveLength(1);
    // 2 pizzas * 200g + 2 extras * 50g = 500g
    expect(movsQueijo[0].quantidade.toString()).toBe("-500");
  });

  it("se o pedido falhar, nenhum estoque é baixado", async () => {
    const { tenantId, queijoId, pizzaId, fichas } = await montarCardapio();
    const consumo = explodirFicha(
      consumoDoCarrinho([{ product: { id: pizzaId }, qt: 1 }]), fichas);

    await expect(
      prismaTest.$transaction(async (tx) => {
        await aplicarMovimentos(tx,
          [...consumo].map(([insumoId, quantidade]) => ({
            insumoId, quantidade: quantidade.negated(), tipo: "SAIDA_VENDA" as const,
          })),
          { tenantId });
        throw new Error("falha ao criar pedido");
      })
    ).rejects.toThrow();

    expect(await prismaTest.stockMovement.count()).toBe(0);
    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo).toBeNull();
  });
});

async function montarCardapio() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Pizzas" },
  });
  const pizza = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: cat.id, nome: "Pizza", preco: 69.9 },
  });
  const extra = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: cat.id, nome: "Queijo Extra",
            preco: 5, isComplement: true },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });

  const fichas = new Map<number, FichaResolvida>([
    [pizza.id, { productId: pizza.id, itens: [{ insumoId: queijo.id, quantidade: D(200) }] }],
    [extra.id, { productId: extra.id, itens: [{ insumoId: queijo.id, quantidade: D(50) }] }],
  ]);

  return { tenantId: tenant.id, queijoId: queijo.id,
           pizzaId: pizza.id, extraId: extra.id, fichas };
}
```

- [ ] **Step 3: Rodar e verificar que falha**

Run: `npx vitest run src/controllers/orderController.estoque.test.ts`
Expected: FAIL.

- [ ] **Step 4: Extrair o bloco `include` duplicado**

Em `src/controllers/orderController.ts`, o mesmo `include` de ~40 linhas aparece no `order.create` e no `order.update`. Extrair para o topo do arquivo, logo após os imports:

```ts
const ORDER_INCLUDE = {
  products: {
    include: {
      complements: { include: { product: { include: { category: true } } } },
      product: { include: { category: true } },
    },
  },
  orderAddress: true,
  user: true,
  order_user: {
    select: { id: true, nome: true, email: true, telefone: true },
  },
  formaPagamento: true,
  cupom: true,
  statuses: true,
} satisfies Prisma.OrderInclude;
```

Adicionar `Prisma` ao import do `@prisma/client` no topo do arquivo.

- [ ] **Step 5: Gerar o `guestToken` antes do create e eliminar o segundo write**

O `guestToken` é `randomBytes(8)` e não depende do retorno do `create`. Antes do bloco de criação (por volta da linha 460), acrescentar:

```ts
const ehConvidado = !user;
const guestToken = ehConvidado ? randomBytes(8).toString("hex") : undefined;
const guestTokenExpiry = ehConvidado
  ? new Date(Date.now() + 24 * 60 * 60 * 1000)
  : undefined;

if (ehConvidado) {
  orderCreateData.guestToken = guestToken;
  orderCreateData.guestTokenExpiry = guestTokenExpiry;
}
```

Em seguida **remover integralmente** o bloco `if (!user) { finalOrder = await prisma.order.update({...}) }` (~linhas 508-548) e a declaração `let finalOrder = order;`. Todas as referências posteriores a `finalOrder` passam a usar `order`.

- [ ] **Step 6: Envolver as escritas numa transação e aplicar a baixa**

Substituir o `const order = await prisma.order.create({...})` e o `if (cupomToUpdate) {...}` por:

```ts
// LEITURAS — fora da transação
const itensConsumo = consumoDoCarrinho(cart);
const fichas = await carregarFichas(
  tenant.id,
  itensConsumo.map((i) => i.productId)
);
const consumo = explodirFicha(itensConsumo, fichas);

// ESCRITAS — tudo ou nada
const order = await prisma.$transaction(async (tx) => {
  const criado = await tx.order.create({
    data: orderCreateData,
    include: ORDER_INCLUDE,
  });

  if (cupomToUpdate) {
    await tx.cupons.update({
      where: { id: cupomToUpdate.id },
      data: { usosAtuais: { increment: 1 } },
    });
  }

  if (consumo.size > 0) {
    await aplicarMovimentos(
      tx,
      [...consumo].map(([insumoId, quantidade]) => ({
        insumoId,
        quantidade: quantidade.negated(), // venda é SAÍDA
        tipo: "SAIDA_VENDA" as const,
      })),
      { tenantId: tenant.id, orderId: criado.id }
    );
  }

  return criado;
});
```

Dois pontos que não podem mudar nesse trecho:

- `aplicarMovimentos` vem **depois** do `tx.order.create`, porque precisa do
  `criado.id`. É o `orderId` gravado aqui que permite ao estorno da Task 7
  localizar as linhas de venda deste pedido — sem ele, cancelar não tem o que
  devolver.
- `quantidade.negated()`: `explodirFicha` devolve o **consumo** (positivo);
  o razão exige sinal, e venda é saída.

Se `orderCreateData` estiver tipado como `any` no arquivo (é o caso hoje), o
`data: orderCreateData` compila direto. Se o TypeScript reclamar do tipo dentro
do `$transaction`, anotar `data: orderCreateData as Prisma.OrderCreateInput`.

- [ ] **Step 7: Adicionar os imports no topo do `orderController.ts`**

```ts
import { consumoDoCarrinho, explodirFicha } from "../services/estoque/explodirFicha";
import { carregarFichas } from "../services/estoque/carregarFichas";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
```

- [ ] **Step 8: Mover a emissão do socket para depois do commit**

Confirmar que o bloco `const io = req.app.get("socketio")` e o `emit` ficam **fora** do `$transaction`, depois dele. Emitir dentro faria um rollback deixar pedido fantasma na tela da cozinha.

- [ ] **Step 9: Remover o `$disconnect()` de `createOrder`**

No `finally` de `createOrder`, remover `await prisma.$disconnect();`. Num servidor de vida longa isso derruba o pool compartilhado e pode abortar transação de outro request. Se o `finally` ficar vazio, remover o bloco inteiro.

**Não tocar** nas outras 34 ocorrências do projeto — estão fora do escopo.

- [ ] **Step 10: Rodar todos os testes**

Run: `npm test`
Expected: PASS — toda a suíte, incluindo os 2 novos.

- [ ] **Step 11: Verificar que o servidor sobe e um pedido real funciona**

```bash
npm run dev
```

Em outro terminal, criar um pedido pelo endpoint e conferir que responde 200 e que o pedido aparece no banco. Sem ficha cadastrada nenhum insumo é movimentado — comportamento esperado nesta etapa.

- [ ] **Step 12: Commit**

```bash
git add src/services/estoque/carregarFichas.ts src/controllers/orderController.ts src/controllers/orderController.estoque.test.ts
git commit -m "feat: createOrder transacional com baixa de estoque por ficha tecnica"
```

---

### Task 7: Estorno no cancelamento

**Files:**
- Create: `src/services/estoque/estornarPedido.ts`
- Modify: `src/controllers/orderController.ts` (`updateOrderStatus`, ~linhas 600-666)
- Create: `src/services/estoque/estornarPedido.test.ts`

**Interfaces:**
- Consumes: `aplicarMovimentos` (Task 5)
- Produces: `estornarPedido(tx: Prisma.TransactionClient, orderId: number, tenantId: number): Promise<void>`

- [ ] **Step 1: Escrever os testes que falham**

`src/services/estoque/estornarPedido.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { estornarPedido } from "./estornarPedido";

const D = (n: string | number) => new Prisma.Decimal(n);

describe("estornarPedido", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("devolve ao estoque a quantidade que saiu", async () => {
    const { tenantId, queijoId, orderId } = await pedidoComBaixa();

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("600"); // 1000 - 400 + 400
  });

  it("usa o custo da linha original, não o custo médio atual", async () => {
    const { tenantId, queijoId, orderId } = await pedidoComBaixa();

    // Compra que muda o custo médio DEPOIS da venda
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.20") }],
        { tenantId }));

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estorno = await prismaTest.stockMovement.findFirst({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" },
    });
    // custo da venda original era 0.05, não o médio atual
    expect(estorno!.custoUnitario.toFixed(2)).toBe("0.05");
  });

  it("estornar duas vezes falha na constraint e não duplica o saldo", async () => {
    const { tenantId, queijoId, orderId } = await pedidoComBaixa();

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    await expect(
      prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId))
    ).rejects.toThrow();

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("600"); // não 1000
  });

  it("pedido sem movimento de venda não faz nada", async () => {
    const { tenantId } = await pedidoComBaixa();
    const fp = await prismaTest.formasPagamento.findFirstOrThrow();
    const vazio = await prismaTest.order.create({
      data: { id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
              shippingPrice: 0, preco: 0, subtotal: 0, status: "preparing",
              origem: "DELIVERY", tempo_estimado: 30 },
    });

    await prismaTest.$transaction((tx) => estornarPedido(tx, vazio.id, tenantId));

    expect(await prismaTest.stockMovement.count({
      where: { orderId: vazio.id },
    })).toBe(0);
  });
});

async function pedidoComBaixa() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  const fp = await prismaTest.formasPagamento.create({
    data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId: tenant.id },
  });
  const order = await prismaTest.order.create({
    data: { id_tenant: tenant.id, formaPagamentoId: fp.id, troco: 0,
            shippingPrice: 0, preco: 70, subtotal: 70, status: "preparing",
            origem: "DELIVERY", tempo_estimado: 30 },
  });

  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx,
      [{ insumoId: queijo.id, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
      { tenantId: tenant.id }));
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx,
      [{ insumoId: queijo.id, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
      { tenantId: tenant.id, orderId: order.id }));

  return { tenantId: tenant.id, queijoId: queijo.id, orderId: order.id };
}
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/estornarPedido.test.ts`
Expected: FAIL — módulo não encontrado.

- [ ] **Step 3: Implementar**

`src/services/estoque/estornarPedido.ts`:

```ts
import { Prisma } from "@prisma/client";
import { aplicarMovimentos } from "./aplicarMovimentos";

/**
 * Devolve ao estoque o que a venda consumiu.
 *
 * Não apaga a saída original — o razão é imutável. Grava uma linha de
 * sinal oposto, preservando o histórico de que o pedido existiu e foi
 * cancelado.
 *
 * O custo vem da linha original, não do custo médio vigente: uma compra
 * entre a venda e o cancelamento pode ter mexido na média, e estornar
 * ao valor novo inventaria lucro ou prejuízo que não aconteceu.
 *
 * Idempotência é garantida pela constraint @@unique([orderId, insumoId,
 * tipo]) — um segundo estorno lança erro no banco em vez de duplicar o
 * saldo. Não usar check-then-write aqui: é corrida.
 */
export async function estornarPedido(
  tx: Prisma.TransactionClient,
  orderId: number,
  tenantId: number
): Promise<void> {
  const vendas = await tx.stockMovement.findMany({
    where: { orderId, tipo: "SAIDA_VENDA" },
  });

  if (vendas.length === 0) return;

  await aplicarMovimentos(
    tx,
    vendas.map((v) => ({
      insumoId: v.insumoId,
      quantidade: v.quantidade.negated(), // saída negativa vira entrada positiva
      tipo: "ESTORNO_CANCELAMENTO" as const,
      custoUnitario: v.custoUnitario,
    })),
    { tenantId, orderId }
  );
}
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/estornarPedido.test.ts`
Expected: PASS — 4 testes.

- [ ] **Step 5: Ligar ao `updateOrderStatus`**

Em `src/controllers/orderController.ts`, substituir o `prisma.order.update` de `updateOrderStatus` por uma transação que estorna quando o pedido passa a `cancelled`:

```ts
const cancelando =
  status === "cancelled" && orderExists.status !== "cancelled";

const updatedOrder = await prisma.$transaction(async (tx) => {
  const atualizado = await tx.order.update({
    where: { id: Number(orderId) },
    data: dataToUpdate,
  });

  if (cancelando) {
    await estornarPedido(tx, Number(orderId), tenant.id);
  }

  return atualizado;
});
```

Importar no topo: `import { estornarPedido } from "../services/estoque/estornarPedido";`

A guarda `orderExists.status !== "cancelled"` evita o erro de constraint no caso comum de o painel reenviar o mesmo status. A constraint continua sendo a defesa real contra a corrida.

- [ ] **Step 6: Remover o `$disconnect()` de `updateOrderStatus`**

No `finally` dessa função, remover `await prisma.$disconnect();`.

- [ ] **Step 7: Rodar todos os testes**

Run: `npm test`
Expected: PASS — suíte completa.

- [ ] **Step 8: Commit**

```bash
git add src/services/estoque/estornarPedido.ts src/services/estoque/estornarPedido.test.ts src/controllers/orderController.ts
git commit -m "feat: estorno de estoque no cancelamento do pedido"
```

---

### Task 8: CRUD de insumos

**Files:**
- Create: `src/controllers/insumoController.ts`
- Create: `src/controllers/insumoController.test.ts`
- Modify: `src/routes/painel-delivery/admin.ts`

**Interfaces:**
- Consumes: modelos da Task 2
- Produces: handlers `listarInsumos`, `criarInsumo`, `atualizarInsumo` — todos `(req: Request, res: Response)`

- [ ] **Step 1: Escrever os testes que falham**

`src/controllers/insumoController.test.ts`. Testa a regra de negócio direto na função, sem subir HTTP:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { UNIDADES_VALIDAS, validarUnidade } from "./insumoController";

describe("validação de unidade base", () => {
  it("aceita as unidades do domínio", () => {
    for (const u of UNIDADES_VALIDAS) expect(validarUnidade(u)).toBe(true);
  });

  it("recusa unidade fora do conjunto", () => {
    expect(validarUnidade("kg")).toBe(false);  // kg vira g na entrada
    expect(validarUnidade("caixa")).toBe(false);
    expect(validarUnidade("")).toBe(false);
  });
});

describe("insumo no banco", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("recusa dois insumos com o mesmo nome no mesmo tenant", async () => {
    const t = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    await prismaTest.insumo.create({
      data: { tenantId: t.id, nome: "Queijo", unidadeBase: "g" },
    });
    await expect(
      prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Queijo", unidadeBase: "g" },
      })
    ).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/controllers/insumoController.test.ts`
Expected: FAIL — módulo não encontrado.

- [ ] **Step 3: Implementar o controller**

`src/controllers/insumoController.ts`:

```ts
import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

/**
 * Unidades base do sistema. Deliberadamente pequeno: massa, volume e
 * contagem. `kg` e `L` não entram — a conversão acontece na ENTRADA
 * (2 caixas x 10.000 g), e o razão vive sempre na unidade base.
 */
export const UNIDADES_VALIDAS = ["g", "ml", "un"] as const;

export function validarUnidade(u: string): boolean {
  return (UNIDADES_VALIDAS as readonly string[]).includes(u);
}

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

export const listarInsumos = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const insumos = await prisma.insumo.findMany({
    where: { tenantId: tenant.id },
    include: { saldo: true },
    orderBy: { nome: "asc" },
  });

  return res.json(
    insumos.map((i) => ({
      id: i.id,
      nome: i.nome,
      unidadeBase: i.unidadeBase,
      ativo: i.ativo,
      estoqueMinimo: i.estoqueMinimo.toString(),
      quantidade: (i.saldo?.quantidade ?? new Prisma.Decimal(0)).toString(),
      custoMedio: (i.saldo?.custoMedio ?? new Prisma.Decimal(0)).toString(),
    }))
  );
};

export const criarInsumo = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { nome, unidadeBase, estoqueMinimo } = req.body as {
    nome?: string; unidadeBase?: string; estoqueMinimo?: string;
  };

  if (!nome?.trim()) return res.status(400).json({ error: "Nome é obrigatório." });
  if (!unidadeBase || !validarUnidade(unidadeBase)) {
    return res.status(400).json({
      error: `unidadeBase deve ser uma de: ${UNIDADES_VALIDAS.join(", ")}`,
    });
  }

  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  try {
    const insumo = await prisma.insumo.create({
      data: {
        tenantId: tenant.id,
        nome: nome.trim(),
        unidadeBase,
        estoqueMinimo: new Prisma.Decimal(estoqueMinimo ?? 0),
      },
    });
    return res.status(201).json(insumo);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return res.status(409).json({ error: "Já existe um insumo com esse nome." });
    }
    throw e;
  }
};

export const atualizarInsumo = async (req: Request, res: Response) => {
  const { tenantSlug, id } = req.params;
  const { nome, estoqueMinimo, ativo } = req.body as {
    nome?: string; estoqueMinimo?: string; ativo?: boolean;
  };

  // unidadeBase NÃO é editável: trocá-la reinterpretaria todo o histórico
  // do razão de uma vez (500 "g" viram 500 "un").
  if ("unidadeBase" in req.body) {
    return res.status(400).json({
      error: "unidadeBase não pode ser alterada após a criação.",
    });
  }

  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const insumo = await prisma.insumo.findFirst({
    where: { id: Number(id), tenantId: tenant.id },
  });
  if (!insumo) return res.status(404).json({ error: "Insumo não encontrado." });

  const atualizado = await prisma.insumo.update({
    where: { id: insumo.id },
    data: {
      ...(nome !== undefined ? { nome: nome.trim() } : {}),
      ...(estoqueMinimo !== undefined
        ? { estoqueMinimo: new Prisma.Decimal(estoqueMinimo) } : {}),
      ...(ativo !== undefined ? { ativo } : {}),
    },
  });
  return res.json(atualizado);
};
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/controllers/insumoController.test.ts`
Expected: PASS — 3 testes.

- [ ] **Step 5: Registrar as rotas**

Em `src/routes/painel-delivery/admin.ts`, adicionar o import e as três rotas. **Atenção ao posicionamento do `verifyJWT`: ele vem ANTES do controller.** Há rotas nesse arquivo com a ordem invertida (linhas ~134-143), que por isso não autenticam — não copiar esse padrão.

```ts
import {
  listarInsumos, criarInsumo, atualizarInsumo,
} from "../../controllers/insumoController";

router.get("/:tenantSlug/insumos", verifyJWT, listarInsumos);
router.post("/:tenantSlug/insumos", verifyJWT, criarInsumo);
router.put("/:tenantSlug/insumos/:id", verifyJWT, atualizarInsumo);
```

- [ ] **Step 6: Verificar no servidor rodando**

```bash
npm run dev
```

```bash
TOKEN=$(curl -s -X POST http://localhost:9000/admin/signin \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@bevon.com.br","senha":"admin123"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')

curl -s -X POST http://localhost:9000/admin/jamal-buurger/insumos \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"nome":"Queijo Mussarela","unidadeBase":"g","estoqueMinimo":"2000"}'

curl -s http://localhost:9000/admin/jamal-buurger/insumos -H "Authorization: Bearer $TOKEN"
```
Expected: 201 na criação, e a listagem trazendo o insumo com `quantidade: "0"`.

- [ ] **Step 7: Commit**

```bash
git add src/controllers/insumoController.ts src/controllers/insumoController.test.ts src/routes/painel-delivery/admin.ts
git commit -m "feat: CRUD de insumos"
```

---

### Task 9: Ficha técnica e detecção de ciclo

**Files:**
- Create: `src/services/estoque/detectarCiclo.ts`
- Create: `src/services/estoque/detectarCiclo.test.ts`
- Create: `src/controllers/fichaTecnicaController.ts`
- Modify: `src/routes/painel-delivery/admin.ts`

**Interfaces:**
- Consumes: modelos da Task 2
- Produces:
  - `detectarCiclo(insumoAlvo: number, insumosConsumidos: number[], grafo: Map<number, number[]>): boolean`
  - handlers `obterFicha`, `salvarFicha`

- [ ] **Step 1: Escrever os testes de ciclo que falham**

`src/services/estoque/detectarCiclo.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { detectarCiclo } from "./detectarCiclo";

// grafo: insumoId -> insumoIds que a ficha DELE consome
describe("detectarCiclo", () => {
  it("detecta autorreferência direta", () => {
    // massa(1) consumindo massa(1)
    expect(detectarCiclo(1, [1], new Map())).toBe(true);
  });

  it("detecta ciclo indireto", () => {
    // massa(1) -> pre-massa(2) -> massa(1)
    const grafo = new Map<number, number[]>([[2, [1]]]);
    expect(detectarCiclo(1, [2], grafo)).toBe(true);
  });

  it("detecta ciclo em três saltos", () => {
    const grafo = new Map<number, number[]>([[2, [3]], [3, [1]]]);
    expect(detectarCiclo(1, [2], grafo)).toBe(true);
  });

  it("aceita cadeia acíclica", () => {
    // massa(1) -> farinha(2), agua(3); nenhuma delas é produzida
    expect(detectarCiclo(1, [2, 3], new Map())).toBe(false);
  });

  it("aceita insumo compartilhado por dois ramos (diamante, sem ciclo)", () => {
    // 1 -> 2, 3 ; 2 -> 4 ; 3 -> 4
    const grafo = new Map<number, number[]>([[2, [4]], [3, [4]]]);
    expect(detectarCiclo(1, [2, 3], grafo)).toBe(false);
  });
});
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/detectarCiclo.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

`src/services/estoque/detectarCiclo.ts`:

```ts
/**
 * Um insumo produzido não pode depender de si mesmo, direta ou
 * indiretamente. Sem esta checagem alguém cadastra "massa consome
 * massa" e o evento de produção fica sem significado — não existe ordem
 * possível de produzir.
 *
 * Busca em profundidade a partir dos insumos que a ficha nova consome,
 * procurando um caminho de volta ao alvo. O `visitados` também impede
 * blowup exponencial num grafo em diamante.
 */
export function detectarCiclo(
  insumoAlvo: number,
  insumosConsumidos: number[],
  grafo: Map<number, number[]>
): boolean {
  const visitados = new Set<number>();
  const pilha = [...insumosConsumidos];

  while (pilha.length > 0) {
    const atual = pilha.pop()!;
    if (atual === insumoAlvo) return true;
    if (visitados.has(atual)) continue;
    visitados.add(atual);
    pilha.push(...(grafo.get(atual) ?? []));
  }

  return false;
}
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/detectarCiclo.test.ts`
Expected: PASS — 5 testes.

- [ ] **Step 5: Implementar o controller de ficha**

`src/controllers/fichaTecnicaController.ts`:

```ts
import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { detectarCiclo } from "../services/estoque/detectarCiclo";

type ItemBody = { insumoId: number; quantidade: string };

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

export const obterFicha = async (req: Request, res: Response) => {
  const { tenantSlug, productId } = req.params;
  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const ficha = await prisma.fichaTecnica.findFirst({
    where: { tenantId: tenant.id, productId: Number(productId) },
    include: { itens: { include: { insumo: true } } },
  });
  if (!ficha) return res.json({ productId: Number(productId), itens: [] });

  return res.json({
    productId: ficha.productId,
    rendimento: ficha.rendimento.toString(),
    itens: ficha.itens.map((i) => ({
      insumoId: i.insumoId,
      nome: i.insumo.nome,
      unidadeBase: i.insumo.unidadeBase,
      quantidade: i.quantidade.toString(),
    })),
  });
};

export const salvarFicha = async (req: Request, res: Response) => {
  const { tenantSlug, productId } = req.params;
  const { itens } = req.body as { itens?: ItemBody[] };

  if (!Array.isArray(itens)) {
    return res.status(400).json({ error: "itens deve ser uma lista." });
  }

  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const produto = await prisma.product.findFirst({
    where: { id: Number(productId), id_tenant: tenant.id },
  });
  if (!produto) return res.status(404).json({ error: "Produto não encontrado." });

  // Todos os insumos precisam pertencer ao tenant — barra referência cruzada.
  const ids = itens.map((i) => i.insumoId);
  const encontrados = await prisma.insumo.findMany({
    where: { id: { in: ids }, tenantId: tenant.id },
    select: { id: true },
  });
  if (encontrados.length !== new Set(ids).size) {
    return res.status(400).json({ error: "Insumo inexistente ou de outro tenant." });
  }

  for (const i of itens) {
    if (new Prisma.Decimal(i.quantidade).lessThanOrEqualTo(0)) {
      return res.status(400).json({ error: "Quantidade deve ser maior que zero." });
    }
  }

  // Ficha de PRODUTO descreve o consumo de UMA unidade vendida.
  // rendimento != 1 criaria consumo fracionário na venda (ver spec §3.2).
  const rendimento = new Prisma.Decimal(1);

  await prisma.$transaction(async (tx) => {
    const ficha = await tx.fichaTecnica.upsert({
      where: { productId: produto.id },
      create: { tenantId: tenant.id, productId: produto.id, rendimento },
      update: { rendimento },
    });
    await tx.fichaTecnicaItem.deleteMany({ where: { fichaId: ficha.id } });
    await tx.fichaTecnicaItem.createMany({
      data: itens.map((i) => ({
        fichaId: ficha.id,
        insumoId: i.insumoId,
        quantidade: new Prisma.Decimal(i.quantidade),
      })),
    });
  });

  return res.json({ ok: true });
};

/**
 * Ficha de insumo produzido (produção interna). Diferente da ficha de
 * produto: aqui `rendimento` importa e o ciclo precisa ser checado.
 */
export const salvarFichaDeInsumo = async (req: Request, res: Response) => {
  const { tenantSlug, insumoId } = req.params;
  const { itens, rendimento } = req.body as {
    itens?: ItemBody[]; rendimento?: string;
  };

  if (!Array.isArray(itens) || itens.length === 0) {
    return res.status(400).json({ error: "itens é obrigatório." });
  }
  const rend = new Prisma.Decimal(rendimento ?? 1);
  if (rend.lessThanOrEqualTo(0)) {
    return res.status(400).json({ error: "rendimento deve ser maior que zero." });
  }

  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const alvo = Number(insumoId);

  // Monta o grafo de dependência entre insumos produzidos do tenant
  // para checar se a ficha nova fecharia um ciclo.
  const fichasDeInsumo = await prisma.fichaTecnica.findMany({
    where: { tenantId: tenant.id, insumoId: { not: null } },
    include: { itens: { select: { insumoId: true } } },
  });
  const grafo = new Map<number, number[]>(
    fichasDeInsumo.map((f) => [f.insumoId!, f.itens.map((i) => i.insumoId)])
  );

  if (detectarCiclo(alvo, itens.map((i) => i.insumoId), grafo)) {
    return res.status(400).json({
      error: "Ficha criaria dependência circular entre insumos.",
    });
  }

  await prisma.$transaction(async (tx) => {
    const ficha = await tx.fichaTecnica.upsert({
      where: { insumoId: alvo },
      create: { tenantId: tenant.id, insumoId: alvo, rendimento: rend },
      update: { rendimento: rend },
    });
    await tx.fichaTecnicaItem.deleteMany({ where: { fichaId: ficha.id } });
    await tx.fichaTecnicaItem.createMany({
      data: itens.map((i) => ({
        fichaId: ficha.id,
        insumoId: i.insumoId,
        quantidade: new Prisma.Decimal(i.quantidade),
      })),
    });
  });

  return res.json({ ok: true });
};
```

- [ ] **Step 6: Registrar as rotas**

Em `src/routes/painel-delivery/admin.ts` — `verifyJWT` antes do controller:

```ts
import {
  obterFicha, salvarFicha, salvarFichaDeInsumo,
} from "../../controllers/fichaTecnicaController";

router.get("/:tenantSlug/products/:productId/ficha", verifyJWT, obterFicha);
router.put("/:tenantSlug/products/:productId/ficha", verifyJWT, salvarFicha);
router.put("/:tenantSlug/insumos/:insumoId/ficha", verifyJWT, salvarFichaDeInsumo);
```

- [ ] **Step 7: Rodar todos os testes**

Run: `npm test`
Expected: PASS — suíte completa.

- [ ] **Step 8: Verificar o fluxo ponta a ponta no servidor**

Com o servidor rodando e um insumo já criado na Task 8, cadastrar a ficha de um produto real e criar um pedido pelo storefront. Conferir que o movimento apareceu:

```bash
docker exec foxdelivery-postgres psql -U foxdelivery -d foxdelivery \
  -c 'SELECT "insumoId", tipo, quantidade, "saldoApos" FROM "StockMovement" ORDER BY id DESC LIMIT 5;'
```
Expected: uma linha `SAIDA_VENDA` com quantidade negativa.

- [ ] **Step 9: Commit**

```bash
git add src/services/estoque/detectarCiclo.ts src/services/estoque/detectarCiclo.test.ts src/controllers/fichaTecnicaController.ts src/routes/painel-delivery/admin.ts
git commit -m "feat: ficha tecnica de produto e de insumo com deteccao de ciclo"
```

---

### Task 10: Endpoints de movimento manual

Entrada por compra, perda, ajuste de inventário e produção.

**Files:**
- Create: `src/controllers/movimentoController.ts`
- Create: `src/controllers/movimentoController.test.ts`
- Modify: `src/routes/painel-delivery/admin.ts`

**Interfaces:**
- Consumes: `aplicarMovimentos` (Task 5)
- Produces: handlers `registrarEntrada`, `registrarPerda`, `registrarAjuste`, `registrarProducao`, `listarMovimentos`

- [ ] **Step 1: Escrever os testes que falham**

`src/controllers/movimentoController.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { calcularAjuste, quantidadeDaEntrada } from "./movimentoController";

const D = (n: string | number) => new Prisma.Decimal(n);

describe("quantidadeDaEntrada", () => {
  it("multiplica embalagens pelo fator de conversão", () => {
    // 2 caixas de 10.000 g
    expect(quantidadeDaEntrada(D(2), D(10000)).toString()).toBe("20000");
  });

  it("fator 1 significa que já veio na unidade base", () => {
    expect(quantidadeDaEntrada(D(500), D(1)).toString()).toBe("500");
  });
});

describe("calcularAjuste", () => {
  it("contagem MENOR que o sistema gera diferença negativa", () => {
    // sistema diz 1000, contamos 850 => -150
    expect(calcularAjuste(D(1000), D(850)).toString()).toBe("-150");
  });

  it("contagem MAIOR que o sistema gera diferença positiva", () => {
    expect(calcularAjuste(D(1000), D(1200)).toString()).toBe("200");
  });

  it("contagem igual gera zero", () => {
    expect(calcularAjuste(D(1000), D(1000)).toString()).toBe("0");
  });

  it("ajusta a partir de saldo negativo", () => {
    // sistema diz -100, contamos 50 => +150
    expect(calcularAjuste(D(-100), D(50)).toString()).toBe("150");
  });
});
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/controllers/movimentoController.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

`src/controllers/movimentoController.ts`:

```ts
import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";

/** Converte embalagem para unidade base: 2 caixas x 10.000 g = 20.000 g. */
export function quantidadeDaEntrada(
  quantidadeEmbalagem: Prisma.Decimal,
  fatorConversao: Prisma.Decimal
): Prisma.Decimal {
  return quantidadeEmbalagem.mul(fatorConversao);
}

/**
 * O movimento de inventário grava a DIFERENÇA, não o total contado.
 * Gravar o total quebraria a invariante: a soma do razão deixaria de
 * bater com o saldo.
 */
export function calcularAjuste(
  saldoSistema: Prisma.Decimal,
  quantidadeContada: Prisma.Decimal
): Prisma.Decimal {
  return quantidadeContada.sub(saldoSistema);
}

async function contexto(tenantSlug: string, insumoId: number) {
  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
  if (!tenant) return { erro: "Tenant não encontrado." as const };
  const insumo = await prisma.insumo.findFirst({
    where: { id: insumoId, tenantId: tenant.id },
  });
  if (!insumo) return { erro: "Insumo não encontrado." as const };
  return { tenant, insumo };
}

export const registrarEntrada = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { insumoId, quantidade, fatorConversao, custoTotal } = req.body as {
    insumoId: number; quantidade: string;
    fatorConversao?: string; custoTotal: string;
  };

  const ctx = await contexto(tenantSlug, Number(insumoId));
  if ("erro" in ctx) return res.status(404).json({ error: ctx.erro });

  const qtd = quantidadeDaEntrada(
    new Prisma.Decimal(quantidade),
    new Prisma.Decimal(fatorConversao ?? 1)
  );
  if (qtd.lessThanOrEqualTo(0)) {
    return res.status(400).json({ error: "Quantidade deve ser maior que zero." });
  }

  const custoUnitario = new Prisma.Decimal(custoTotal).div(qtd);

  await prisma.$transaction((tx) =>
    aplicarMovimentos(tx,
      [{ insumoId: ctx.insumo.id, quantidade: qtd,
         tipo: "ENTRADA_COMPRA", custoUnitario }],
      { tenantId: ctx.tenant.id })
  );

  return res.status(201).json({ ok: true, quantidade: qtd.toString() });
};

export const registrarPerda = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { insumoId, quantidade, motivo } = req.body as {
    insumoId: number; quantidade: string; motivo?: string;
  };

  if (!motivo?.trim()) {
    return res.status(400).json({ error: "Motivo é obrigatório em perda." });
  }

  const ctx = await contexto(tenantSlug, Number(insumoId));
  if ("erro" in ctx) return res.status(404).json({ error: ctx.erro });

  const qtd = new Prisma.Decimal(quantidade);
  if (qtd.lessThanOrEqualTo(0)) {
    return res.status(400).json({ error: "Quantidade deve ser maior que zero." });
  }

  await prisma.$transaction((tx) =>
    aplicarMovimentos(tx,
      [{ insumoId: ctx.insumo.id, quantidade: qtd.negated(), tipo: "PERDA" }],
      { tenantId: ctx.tenant.id, motivo: motivo.trim() })
  );

  return res.status(201).json({ ok: true });
};

export const registrarAjuste = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { insumoId, quantidadeContada, motivo } = req.body as {
    insumoId: number; quantidadeContada: string; motivo?: string;
  };

  if (!motivo?.trim()) {
    return res.status(400).json({ error: "Motivo é obrigatório em ajuste." });
  }

  const ctx = await contexto(tenantSlug, Number(insumoId));
  if ("erro" in ctx) return res.status(404).json({ error: ctx.erro });

  const saldo = await prisma.stock.findUnique({
    where: { insumoId: ctx.insumo.id },
  });
  const saldoSistema = saldo?.quantidade ?? new Prisma.Decimal(0);
  const diferenca = calcularAjuste(
    saldoSistema, new Prisma.Decimal(quantidadeContada)
  );

  if (diferenca.isZero()) {
    return res.json({ ok: true, diferenca: "0", observacao: "Sem divergência." });
  }

  await prisma.$transaction((tx) =>
    aplicarMovimentos(tx,
      [{ insumoId: ctx.insumo.id, quantidade: diferenca,
         tipo: "AJUSTE_INVENTARIO",
         custoUnitario: saldo?.custoMedio ?? new Prisma.Decimal(0) }],
      { tenantId: ctx.tenant.id, motivo: motivo.trim() })
  );

  return res.status(201).json({ ok: true, diferenca: diferenca.toString() });
};

/**
 * Produção interna: consome a ficha do insumo produzido e gera saldo dele.
 * Duas pernas no mesmo movimento — PRODUCAO_CONSUMO nos ingredientes e
 * PRODUCAO_ENTRADA no produzido — numa transação só.
 */
export const registrarProducao = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { insumoId, execucoes } = req.body as {
    insumoId: number; execucoes?: string;
  };

  const ctx = await contexto(tenantSlug, Number(insumoId));
  if ("erro" in ctx) return res.status(404).json({ error: ctx.erro });

  const vezes = new Prisma.Decimal(execucoes ?? 1);
  if (vezes.lessThanOrEqualTo(0)) {
    return res.status(400).json({ error: "execucoes deve ser maior que zero." });
  }

  const ficha = await prisma.fichaTecnica.findUnique({
    where: { insumoId: ctx.insumo.id },
    include: { itens: true },
  });
  if (!ficha) {
    return res.status(400).json({
      error: "Insumo não tem ficha de produção cadastrada.",
    });
  }

  const consumos = ficha.itens.map((i) => ({
    insumoId: i.insumoId,
    quantidade: i.quantidade.mul(vezes).negated(),
    tipo: "PRODUCAO_CONSUMO" as const,
  }));

  const producao = {
    insumoId: ctx.insumo.id,
    quantidade: ficha.rendimento.mul(vezes),
    tipo: "PRODUCAO_ENTRADA" as const,
    custoUnitario: await custoDaProducao(ficha.itens, vezes, ficha.rendimento),
  };

  await prisma.$transaction((tx) =>
    aplicarMovimentos(tx, [...consumos, producao], { tenantId: ctx.tenant.id })
  );

  return res.status(201).json({
    ok: true, produzido: producao.quantidade.toString(),
  });
};

/** Custo unitário do produzido = custo dos insumos / rendimento total. */
async function custoDaProducao(
  itens: { insumoId: number; quantidade: Prisma.Decimal }[],
  vezes: Prisma.Decimal,
  rendimento: Prisma.Decimal
): Promise<Prisma.Decimal> {
  const saldos = await prisma.stock.findMany({
    where: { insumoId: { in: itens.map((i) => i.insumoId) } },
  });
  const custoPorInsumo = new Map(saldos.map((s) => [s.insumoId, s.custoMedio]));

  let total = new Prisma.Decimal(0);
  for (const i of itens) {
    const custo = custoPorInsumo.get(i.insumoId) ?? new Prisma.Decimal(0);
    total = total.add(i.quantidade.mul(vezes).mul(custo));
  }

  const rendimentoTotal = rendimento.mul(vezes);
  return rendimentoTotal.isZero() ? new Prisma.Decimal(0) : total.div(rendimentoTotal);
}

export const listarMovimentos = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { insumoId, desde, ate } = req.query as {
    insumoId?: string; desde?: string; ate?: string;
  };

  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const movs = await prisma.stockMovement.findMany({
    where: {
      tenantId: tenant.id,
      ...(insumoId ? { insumoId: Number(insumoId) } : {}),
      ...(desde || ate
        ? { created_at: {
              ...(desde ? { gte: new Date(desde) } : {}),
              ...(ate ? { lte: new Date(ate) } : {}) } }
        : {}),
    },
    include: { insumo: { select: { nome: true, unidadeBase: true } } },
    orderBy: { id: "desc" },
    take: 500,
  });

  return res.json(
    movs.map((m) => ({
      id: m.id,
      insumoId: m.insumoId,
      insumo: m.insumo.nome,
      unidade: m.insumo.unidadeBase,
      tipo: m.tipo,
      quantidade: m.quantidade.toString(),
      custoUnitario: m.custoUnitario.toString(),
      saldoApos: m.saldoApos.toString(),
      orderId: m.orderId,
      motivo: m.motivo,
      data: m.created_at,
    }))
  );
};
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/controllers/movimentoController.test.ts`
Expected: PASS — 6 testes.

- [ ] **Step 5: Registrar as rotas**

```ts
import {
  registrarEntrada, registrarPerda, registrarAjuste,
  registrarProducao, listarMovimentos,
} from "../../controllers/movimentoController";

router.post("/:tenantSlug/estoque/entrada",   verifyJWT, registrarEntrada);
router.post("/:tenantSlug/estoque/perda",     verifyJWT, registrarPerda);
router.post("/:tenantSlug/estoque/ajuste",    verifyJWT, registrarAjuste);
router.post("/:tenantSlug/estoque/producao",  verifyJWT, registrarProducao);
router.get("/:tenantSlug/estoque/movimentos", verifyJWT, listarMovimentos);
```

- [ ] **Step 6: Verificar no servidor**

```bash
curl -s -X POST http://localhost:9000/admin/jamal-buurger/estoque/entrada \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"insumoId":1,"quantidade":"2","fatorConversao":"10000","custoTotal":"420.00"}'

curl -s "http://localhost:9000/admin/jamal-buurger/estoque/movimentos" \
  -H "Authorization: Bearer $TOKEN"
```
Expected: entrada de 20000 g com `custoUnitario` `0.021`.

- [ ] **Step 7: Commit**

```bash
git add src/controllers/movimentoController.ts src/controllers/movimentoController.test.ts src/routes/painel-delivery/admin.ts
git commit -m "feat: endpoints de entrada, perda, ajuste, producao e extrato"
```

---

### Task 11: Reconciliação, alertas e o teste de propriedade da invariante

A task que fecha a promessa do sistema.

**Files:**
- Create: `src/services/estoque/reconciliacao.ts`
- Create: `src/services/estoque/invariante.test.ts`
- Create: `src/controllers/estoqueSaudeController.ts`
- Modify: `src/routes/painel-delivery/admin.ts`

**Interfaces:**
- Consumes: `aplicarMovimentos` (Task 5)
- Produces:
  - `type Divergencia = { insumoId: number; nome: string; saldo: string; razao: string }`
  - `reconciliar(tenantId: number): Promise<Divergencia[]>`
  - handlers `getReconciliacao`, `getAlertas`

- [ ] **Step 1: Escrever o teste de propriedade que falha**

`src/services/estoque/invariante.test.ts`. Este é o teste mais importante da suíte: gera movimentação aleatória de todos os tipos e afirma que o razão continua explicando o saldo.

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma, TipoMovimento } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { reconciliar } from "./reconciliacao";

const D = (n: string | number) => new Prisma.Decimal(n);

/** PRNG determinístico — teste que falha precisa falhar de novo igual. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

describe("invariante SUM(razão) == saldo", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("sobrevive a 300 movimentos aleatórios de todos os tipos", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });

    const insumos = await Promise.all(
      ["Queijo", "Farinha", "Caixa", "Molho"].map((nome) =>
        prismaTest.insumo.create({
          data: { tenantId: tenant.id, nome, unidadeBase: "g" },
        })
      )
    );

    const tipos: TipoMovimento[] = [
      "ENTRADA_COMPRA", "SAIDA_VENDA", "PERDA",
      "AJUSTE_INVENTARIO", "PRODUCAO_CONSUMO", "PRODUCAO_ENTRADA",
    ];
    const rand = rng(42);

    for (let i = 0; i < 300; i++) {
      const insumo = insumos[Math.floor(rand() * insumos.length)];
      const tipo = tipos[Math.floor(rand() * tipos.length)];
      const magnitude = D((rand() * 1000).toFixed(3));
      const ehEntrada =
        tipo === "ENTRADA_COMPRA" || tipo === "PRODUCAO_ENTRADA" ||
        (tipo === "AJUSTE_INVENTARIO" && rand() > 0.5);

      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: insumo.id,
          quantidade: ehEntrada ? magnitude : magnitude.negated(),
          tipo,
          custoUnitario: D((rand() * 0.1).toFixed(6)),
        }], { tenantId: tenant.id, motivo: "teste" })
      );
    }

    const divergencias = await reconciliar(tenant.id);
    expect(divergencias).toEqual([]);
  });

  it("detecta divergência quando o saldo é corrompido por fora", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: insumo.id, quantidade: D(1000),
           tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
        { tenantId: tenant.id }));

    // Corrompe o saldo direto na tabela — simula o bug que a
    // reconciliação existe para pegar. Stock NÃO tem trigger; só o razão.
    await prismaTest.stock.update({
      where: { insumoId: insumo.id },
      data: { quantidade: D(999) },
    });

    const divergencias = await reconciliar(tenant.id);
    expect(divergencias).toHaveLength(1);
    expect(divergencias[0].saldo).toBe("999");
    expect(divergencias[0].razao).toBe("1000");
  });
});
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/invariante.test.ts`
Expected: FAIL — `reconciliacao` não existe.

- [ ] **Step 3: Implementar a reconciliação**

`src/services/estoque/reconciliacao.ts`:

```ts
import { prisma } from "../../lib/prisma";

export type Divergencia = {
  insumoId: number;
  nome: string;
  saldo: string;
  razao: string;
};

/**
 * A invariante do sistema: a soma do razão precisa explicar o saldo.
 *
 * Comparação exata, sem tolerância — só possível porque as colunas são
 * numeric (Decimal), não double. Com Float seria necessário um epsilon,
 * e uma divergência real menor que o epsilon passaria despercebida.
 *
 * Retorna a lista de divergências. Lista vazia = estoque íntegro.
 * NUNCA corrige automaticamente: sobrescrever o saldo apagaria a
 * evidência do bug e faria o sistema voltar a parecer certo enquanto
 * continua errando. A correção é decisão humana e entra no razão como
 * AJUSTE_INVENTARIO.
 */
export async function reconciliar(tenantId: number): Promise<Divergencia[]> {
  return prisma.$queryRaw<Divergencia[]>`
    SELECT s."insumoId"                           AS "insumoId",
           i.nome                                 AS nome,
           s.quantidade::text                     AS saldo,
           COALESCE(SUM(m.quantidade), 0)::text   AS razao
    FROM "Stock" s
    JOIN "Insumo" i ON i.id = s."insumoId"
    LEFT JOIN "StockMovement" m ON m."insumoId" = s."insumoId"
    WHERE s."tenantId" = ${tenantId}
    GROUP BY s."insumoId", i.nome, s.quantidade
    HAVING s.quantidade <> COALESCE(SUM(m.quantidade), 0)
  `;
}
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/invariante.test.ts`
Expected: PASS — 2 testes. O primeiro leva alguns segundos (300 transações).

- [ ] **Step 5: Implementar o controller de saúde e alertas**

`src/controllers/estoqueSaudeController.ts`:

```ts
import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { reconciliar } from "../services/estoque/reconciliacao";

export const getReconciliacao = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const divergencias = await reconciliar(tenant.id);

  // 409 quando há divergência: é anomalia que exige ação, não um 200
  // com um campo que ninguém olha.
  return res.status(divergencias.length === 0 ? 200 : 409).json({
    integro: divergencias.length === 0,
    divergencias,
  });
};

export const getAlertas = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  const insumos = await prisma.insumo.findMany({
    where: { tenantId: tenant.id, ativo: true },
    include: { saldo: true },
  });

  const negativos: any[] = [];
  const abaixoDoMinimo: any[] = [];

  for (const i of insumos) {
    const qtd = i.saldo?.quantidade;
    if (!qtd) continue;
    const linha = {
      insumoId: i.id, nome: i.nome, unidadeBase: i.unidadeBase,
      quantidade: qtd.toString(), estoqueMinimo: i.estoqueMinimo.toString(),
    };
    if (qtd.lessThan(0)) negativos.push(linha);
    else if (qtd.lessThan(i.estoqueMinimo)) abaixoDoMinimo.push(linha);
  }

  // Produto ativo sem ficha vende sem baixar nada — é furo silencioso
  // de inventário, então entra como alerta.
  const semFicha = await prisma.product.findMany({
    where: { id_tenant: tenant.id, ativo: true, fichaTecnica: null },
    select: { id: true, nome: true },
  });

  return res.json({ negativos, abaixoDoMinimo, produtosSemFicha: semFicha });
};
```

- [ ] **Step 6: Registrar as rotas**

```ts
import {
  getReconciliacao, getAlertas,
} from "../../controllers/estoqueSaudeController";

router.get("/:tenantSlug/estoque/reconciliacao", verifyJWT, getReconciliacao);
router.get("/:tenantSlug/estoque/alertas",       verifyJWT, getAlertas);
```

- [ ] **Step 7: Rodar a suíte completa**

Run: `npm test`
Expected: PASS — todos os arquivos de teste.

- [ ] **Step 8: Verificar no servidor**

```bash
curl -s http://localhost:9000/admin/jamal-buurger/estoque/reconciliacao \
  -H "Authorization: Bearer $TOKEN"
curl -s http://localhost:9000/admin/jamal-buurger/estoque/alertas \
  -H "Authorization: Bearer $TOKEN"
```
Expected: `{"integro":true,"divergencias":[]}` com HTTP 200, e o objeto de alertas listando os produtos ativos ainda sem ficha.

- [ ] **Step 9: Compilar para garantir que não há erro de tipo**

Run: `npm run build`
Expected: `tsc` sem erros. O projeto usa `strict: true` — erros de `Decimal` vs `number` aparecem aqui.

- [ ] **Step 10: Commit**

```bash
git add src/services/estoque/reconciliacao.ts src/services/estoque/invariante.test.ts src/controllers/estoqueSaudeController.ts src/routes/painel-delivery/admin.ts
git commit -m "feat: reconciliacao da invariante, alertas e teste de propriedade"
```

---

## Cobertura da spec

| Seção da spec | Task |
|---|---|
| §3 Modelo de dados | 2 |
| §3.2 Semântica de `rendimento` | 9 (produto), 10 (produção) |
| §3.3 Back-relations | 2 |
| §4 Motor de baixa (puro) | 3, 4 |
| §4.1 Regras de `aplicarMovimentos` | 5 |
| §5.2 `createOrder` transacional | 6 |
| §5.3 Cancelamento e idempotência | 7 |
| §5.4 Escopo do `$disconnect()` | 6, 7 |
| §6.1 `Decimal` em vez de `Float` | 2 (schema), constraint global |
| §6.2 Trigger append-only | 2 |
| §6.3 Invariante | 11 |
| §6.4 Divergência alerta, não corrige | 11 |
| §6.5 Alertas | 11 |
| §7 API | 8, 9, 10, 11 |
| §8 Testes | 1, e a cada task |
