# Estoque por Lote com Validade (FEFO) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir o saldo agregado por insumo por saldo por lote, onde cada compra gera um lote com quantidade, custo e validade próprios, e a saída consome primeiro o lote que vence antes.

**Architecture:** `StockLote` guarda o saldo real; `Stock.quantidade` passa a ser um agregado de leitura rápida. `aplicarMovimentos` trava todos os lotes do insumo em ordem de id, reordena em memória para FEFO, e grava um movimento por lote tocado. Três invariantes, todas somas puras.

**Tech Stack:** TypeScript (CommonJS, strict), Express 4, Prisma 5.17, PostgreSQL 16 (docker-compose), Vitest, `Prisma.Decimal`.

**Spec:** `docs/superpowers/specs/2026-08-26-estoque-lote-design.md`

## Global Constraints

- **Nunca `Float`.** Toda quantidade e custo é `Decimal @db.Decimal(18, 6)` no Prisma e `Prisma.Decimal` em TypeScript. Nunca converter para `number` em cálculo.
- **`StockMovement` continua append-only.** O trigger `stock_movement_append_only` permanece ativo, inclusive durante a migração. **Nenhum `UPDATE` em `StockMovement`, jamais** — é por isso que `loteId` é nullable e existe `quantidadeInicial`.
- **`quantidade` sempre COM SINAL**: negativo = saída.
- **Ordem de trava**: insumos em ordem crescente de `insumoId` (nível externo); lotes em ordem crescente de `id` (nível interno). **FEFO é ordem de consumo, não de trava.**
- **Venda nunca é bloqueada por falta.** Saída sem cobertura vai para o lote virtual.
- **Ao asserir que algo falha, asserir COMO falha** (código de erro, mensagem). Um `.rejects.toThrow()` pelado custou quatro correções no plano anterior; não o reintroduza.
- Banco de testes é `foxdelivery_test`. Nenhum teste roda contra `foxdelivery`, que tem dados reais.
- Commits em português, prefixo `feat:`, `test:`, `fix:` ou `chore:`.

## Decisão de plano: `custoMedio` sai da coluna, permanece na API

A spec §1.2 remove `Stock.custoMedio`. Ela **não** fala do campo `custoMedio` que
`listarInsumos` devolve — e o frontend já construído (branch `feat/estoque-frontend`)
lê esse campo.

**Decisão:** a coluna sai; o campo da resposta permanece, agora **derivado** dos
lotes:

```
custoMedio = SUM(lote.quantidade × lote.custoUnitario) / SUM(lote.quantidade)
```

Calculado em SQL, sobre lotes de quantidade positiva. Quando o total é zero ou
negativo, devolve `"0"`.

Isso mantém o contrato da API estável entre os blocos e é honesto: a média
ponderada dos lotes **é** o custo médio daquele estoque. O bloco 2 acrescentará
`valorEmEstoque`; nada precisa ser removido da resposta.

---

### Task 1: Schema, migration e migração de dados

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/<timestamp>_estoque_lote/migration.sql` (gerado, depois editado)
- Create: `src/services/estoque/migracaoLote.test.ts`

**Interfaces:**
- Consumes: `src/test/db.ts` (`prismaTest`, `limparEstoque`)
- Produces: modelo `StockLote`, enum `TipoInsumo`, `Insumo.tipo`, `Insumo.codigo`, `StockMovement.loteId`, e a constraint `@@unique([orderId, insumoId, tipo, loteId])`

- [ ] **Step 1: Alterar o schema**

Acrescentar ao `prisma/schema.prisma`:

```prisma
enum TipoInsumo {
  MATERIA_PRIMA
  PRODUZIDO
  REVENDA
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
```

Em `model Insumo`, acrescentar:

```prisma
  tipo   TipoInsumo @default(MATERIA_PRIMA)
  codigo String?
  lotes  StockLote[]

  @@unique([tenantId, codigo])
```

Em `model StockMovement`, acrescentar `loteId` e **trocar** a constraint única:

```prisma
  lote   StockLote? @relation(fields: [loteId], references: [id])
  loteId Int?

  @@unique([orderId, insumoId, tipo, loteId])
```

Em `model Stock`, **remover** a linha `custoMedio`.

Em `model Tenant`, acrescentar a back-relation:

```prisma
  stockLotes StockLote[]
```

- [ ] **Step 2: Validar o schema**

Run: `npx prisma validate`
Expected: `The schema at prisma/schema.prisma is valid`.

- [ ] **Step 3: Gerar a migration sem aplicar**

```bash
npx prisma migrate dev --name estoque_lote --create-only
```

⚠️ Se o Prisma propuser **resetar o banco** ou avisar de perda de dados que você não entenda, **PARE e reporte BLOCKED** com a mensagem exata. O banco `foxdelivery` tem dados reais. Não aceite reset.

- [ ] **Step 4: Editar o `migration.sql` gerado**

O Prisma vai gerar as tabelas e o `DROP COLUMN "custoMedio"`. Você precisa
**reordenar** e **acrescentar** duas coisas.

A ordem final tem que ser:

1. `CREATE TYPE "TipoInsumo"` (gerado)
2. `ALTER TABLE "Insumo"` — `tipo`, `codigo`, índice único (gerado)
3. `CREATE TABLE "StockLote"` + índices + FKs (gerado)
4. **Índice único parcial do lote virtual** (acrescentar à mão)
5. `ALTER TABLE "StockMovement" ADD COLUMN "loteId"` + FK (gerado)
6. Trocar a constraint única de `StockMovement` (gerado)
7. **O `INSERT` do lote inicial** (acrescentar à mão)
8. `ALTER TABLE "Stock" DROP COLUMN "custoMedio"` (gerado — **mover para o fim**)

O passo 7 precisa da tabela criada (3) e do `custoMedio` ainda existindo (antes de 8). Se o Prisma pôs o `DROP COLUMN` antes, mova-o para o final.

Acrescente no ponto 4:

```sql
-- Só pode existir um lote "sem origem" por insumo, e ele é criado sob
-- concorrência. Prisma não modela índice parcial, então vem como SQL cru,
-- do mesmo jeito que o trigger append-only.
CREATE UNIQUE INDEX stock_lote_sem_origem_unico
  ON "StockLote" ("insumoId") WHERE "semOrigem" = true;
```

Acrescente no ponto 7:

```sql
-- Um lote por insumo com saldo, carregando o custo médio vigente como custo
-- do lote. É a melhor aproximação disponível e é honesta: é literalmente o
-- custo médio daquele estoque.
--
-- quantidadeInicial recebe o mesmo valor porque loteId NÃO PODE ser
-- backfilled nos movimentos existentes: o trigger append-only recusa UPDATE.
-- É esse campo que faz a invariante fechar entre as duas eras.
INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial","quantidade",
                         "custoUnitario","validade","semOrigem","created_at","updated_at")
SELECT s."tenantId", s."insumoId", s.quantidade, s.quantidade,
       s."custoMedio", NULL, false, NOW(), NOW()
FROM "Stock" s
WHERE s.quantidade <> 0;
```

- [ ] **Step 5: Aplicar e gerar o client**

```bash
npx prisma migrate dev
npx prisma generate
```

- [ ] **Step 6: Escrever o teste da migração**

`src/services/estoque/migracaoLote.test.ts`. Este teste prova que a migração
preservou as invariantes — o risco central da task.

```ts
import { describe, it, expect } from "vitest";
import { prismaTest } from "../../test/db";

/**
 * Não recria a migração; verifica o estado que ela deixou no banco de teste
 * (o globalSetup aplica `prisma migrate deploy` antes da suíte).
 */
describe("migração para lote", () => {
  it("todo insumo com saldo tem lote, e o lote bate com o saldo", async () => {
    const linhas = await prismaTest.$queryRawUnsafe<
      { insumoId: number; saldo: string; somaLotes: string }[]
    >(`
      SELECT s."insumoId",
             s.quantidade::text                        AS saldo,
             COALESCE(SUM(l.quantidade), 0)::text      AS "somaLotes"
      FROM "Stock" s
      LEFT JOIN "StockLote" l ON l."insumoId" = s."insumoId"
      GROUP BY s."insumoId", s.quantidade
      HAVING s.quantidade <> COALESCE(SUM(l.quantidade), 0)
    `);
    expect(linhas).toEqual([]);
  });

  it("nenhum movimento foi alterado: loteId nulo nos pré-existentes", async () => {
    // O trigger append-only recusa UPDATE. Se algum movimento antigo tiver
    // loteId, alguém desabilitou o trigger — o que é proibido.
    const [{ count }] = await prismaTest.$queryRawUnsafe<{ count: bigint }[]>(`
      SELECT COUNT(*)::bigint AS count FROM "StockMovement"
      WHERE "loteId" IS NOT NULL AND id <= (
        SELECT COALESCE(MAX(id), 0) FROM "StockMovement"
      ) AND created_at < (SELECT MIN(created_at) FROM "StockLote")
    `);
    expect(Number(count)).toBe(0);
  });

  it("Stock nao tem mais custoMedio", async () => {
    const cols = await prismaTest.$queryRawUnsafe<{ column_name: string }[]>(`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'Stock' AND column_name = 'custoMedio'
    `);
    expect(cols).toEqual([]);
  });

  it("o indice parcial do lote virtual existe e e unico", async () => {
    const idx = await prismaTest.$queryRawUnsafe<{ indexname: string }[]>(`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'StockLote' AND indexname = 'stock_lote_sem_origem_unico'
    `);
    expect(idx).toHaveLength(1);
  });
});
```

- [ ] **Step 7: Rodar**

Run: `npm test`
Expected: os 4 testes de migração passam. Testes antigos que leem `custoMedio` vão falhar — isso é esperado e será corrigido nas tasks 3 e 7. Registre no relatório quais falharam.

- [ ] **Step 8: Commit**

```bash
git add prisma/schema.prisma prisma/migrations src/services/estoque/migracaoLote.test.ts
git commit -m "feat: schema de lote com validade e migracao do saldo agregado"
```

---

### Task 2: `ordenarFefo` (função pura)

**Files:**
- Create: `src/services/estoque/ordenarFefo.ts`
- Create: `src/services/estoque/ordenarFefo.test.ts`

**Interfaces:**
- Consumes: nada
- Produces:
  - `type LoteConsumivel = { id: number; quantidade: Prisma.Decimal; custoUnitario: Prisma.Decimal; validade: Date | null; semOrigem: boolean }`
  - `ordenarFefo(lotes: LoteConsumivel[]): LoteConsumivel[]`

- [ ] **Step 1: Escrever os testes que falham**

`src/services/estoque/ordenarFefo.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { ordenarFefo, type LoteConsumivel } from "./ordenarFefo";

const D = (n: string | number) => new Prisma.Decimal(n);

function lote(
  id: number, qtd: string | number, validade: string | null, semOrigem = false
): LoteConsumivel {
  return {
    id,
    quantidade: D(qtd),
    custoUnitario: D("0.05"),
    validade: validade ? new Date(validade) : null,
    semOrigem,
  };
}

describe("ordenarFefo", () => {
  it("ordena por validade crescente", () => {
    const r = ordenarFefo([
      lote(1, 100, "2026-09-10"),
      lote(2, 100, "2026-08-28"),
    ]);
    expect(r.map((l) => l.id)).toEqual([2, 1]);
  });

  it("lote SEM validade vai para o FIM", () => {
    // Lote sem validade nunca vence; não deve sair antes de um que está vencendo.
    const r = ordenarFefo([
      lote(1, 100, null),
      lote(2, 100, "2026-09-10"),
    ]);
    expect(r.map((l) => l.id)).toEqual([2, 1]);
  });

  it("empate de validade decide pelo id menor (compra mais antiga)", () => {
    const r = ordenarFefo([
      lote(7, 100, "2026-08-28"),
      lote(3, 100, "2026-08-28"),
    ]);
    expect(r.map((l) => l.id)).toEqual([3, 7]);
  });

  it("dois lotes sem validade decidem pelo id", () => {
    const r = ordenarFefo([lote(9, 100, null), lote(4, 100, null)]);
    expect(r.map((l) => l.id)).toEqual([4, 9]);
  });

  it("descarta lote com quantidade zero ou negativa", () => {
    const r = ordenarFefo([
      lote(1, 0, "2026-08-28"),
      lote(2, "-400", null, true),
      lote(3, 100, "2026-09-10"),
    ]);
    expect(r.map((l) => l.id)).toEqual([3]);
  });

  it("lote virtual POSITIVO participa, e sai por ultimo", () => {
    // O virtual pode ficar positivo via ajuste de inventário. Tendo
    // validade nula, é consumido depois dos lotes com validade rastreada.
    const r = ordenarFefo([
      lote(5, 200, null, true),
      lote(6, 100, "2026-09-10"),
    ]);
    expect(r.map((l) => l.id)).toEqual([6, 5]);
  });

  it("nao muta o array recebido", () => {
    const entrada = [lote(1, 100, "2026-09-10"), lote(2, 100, "2026-08-28")];
    ordenarFefo(entrada);
    expect(entrada.map((l) => l.id)).toEqual([1, 2]);
  });
});
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/ordenarFefo.test.ts`
Expected: FAIL — `Failed to resolve import "./ordenarFefo"`.

- [ ] **Step 3: Implementar**

`src/services/estoque/ordenarFefo.ts`:

```ts
import { Prisma } from "@prisma/client";

export type LoteConsumivel = {
  id: number;
  quantidade: Prisma.Decimal;
  custoUnitario: Prisma.Decimal;
  validade: Date | null;
  semOrigem: boolean;
};

/**
 * Ordem de CONSUMO (FEFO — First Expired, First Out): validade crescente,
 * lote sem validade por último, empate decidido pelo id menor.
 *
 * ATENÇÃO: esta NÃO é a ordem de TRAVA. As duas são diferentes de propósito.
 * Travar por validade permitiria deadlock (transação A segura o lote 7 e quer
 * o 3, B segura o 3 e quer o 7). O chamador trava TODOS os lotes do insumo em
 * ordem de `id` e só depois reordena aqui, em memória, sem adquirir trava nova.
 *
 * Lote com quantidade <= 0 é descartado: não há o que consumir dele. Isso
 * inclui o lote virtual quando negativo — mas não quando positivo, caso em que
 * ele participa normalmente e, por ter validade nula, sai por último.
 */
export function ordenarFefo(lotes: LoteConsumivel[]): LoteConsumivel[] {
  return lotes
    .filter((l) => l.quantidade.greaterThan(0))
    .slice()
    .sort((a, b) => {
      if (a.validade && b.validade) {
        const d = a.validade.getTime() - b.validade.getTime();
        if (d !== 0) return d;
      } else if (a.validade && !b.validade) {
        return -1;
      } else if (!a.validade && b.validade) {
        return 1;
      }
      return a.id - b.id;
    });
}
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/ordenarFefo.test.ts`
Expected: PASS — 7 testes.

- [ ] **Step 5: Commit**

```bash
git add src/services/estoque/ordenarFefo.ts src/services/estoque/ordenarFefo.test.ts
git commit -m "feat: ordenacao FEFO de lotes"
```

---

### Task 3: `aplicarMovimentos` com lotes

O coração desta rodada. Reescreve a função que hoje mantém saldo e custo médio.

**Files:**
- Modify: `src/services/estoque/aplicarMovimentos.ts` (reescrita)
- Modify: `src/services/estoque/aplicarMovimentos.test.ts` (reescrita)

**Interfaces:**
- Consumes: `ordenarFefo`, `LoteConsumivel` (Task 2); modelos da Task 1
- Produces:
  - `type MovimentoInput = { insumoId: number; quantidade: Prisma.Decimal; tipo: TipoMovimento; custoUnitario?: Prisma.Decimal; validade?: Date | null; loteId?: number }`
  - `type OrigemMovimento = { tenantId: number; orderId?: number; userTenantId?: number; motivo?: string }` — **inalterado**
  - `aplicarMovimentos(tx, movimentos, origem): Promise<void>` — **assinatura inalterada**

- [ ] **Step 1: Reescrever os testes**

Substitua `src/services/estoque/aplicarMovimentos.test.ts`. Os testes de custo médio saem (a função morreu); entram os de lote.

Cenário auxiliar reutilizado:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";

const D = (n: string | number) => new Prisma.Decimal(n);

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { tenantId: tenant.id, queijoId: queijo.id };
}

async function saldoInsumo(insumoId: number) {
  const s = await prismaTest.stock.findUnique({ where: { insumoId } });
  return s?.quantidade.toString() ?? null;
}
```

Os testes:

```ts
describe("aplicarMovimentos com lotes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("entrada CRIA um lote, nao soma em lote existente", async () => {
    const { tenantId, queijoId } = await cenario();

    for (const custo of ["0.04", "0.06"]) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(1000),
          tipo: "ENTRADA_COMPRA", custoUnitario: D(custo),
        }], { tenantId }));
    }

    const lotes = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId }, orderBy: { id: "asc" },
    });
    expect(lotes).toHaveLength(2);
    expect(lotes.map((l) => l.custoUnitario.toFixed(2))).toEqual(["0.04", "0.06"]);
    expect(await saldoInsumo(queijoId)).toBe("2000");
  });

  it("saida ATRAVESSA lotes em ordem FEFO, um movimento por lote", async () => {
    const { tenantId, queijoId } = await cenario();

    // lote que vence depois, criado primeiro
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(300), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
      }], { tenantId }));
    // lote que vence antes
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(200), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.20"), validade: new Date("2026-09-01"),
      }], { tenantId }));

    // consome 350: esgota o de 200 (vence antes) e tira 150 do de 300
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-350), tipo: "SAIDA_VENDA",
      }], { tenantId }));

    const saidas = await prismaTest.stockMovement.findMany({
      where: { insumoId: queijoId, tipo: "SAIDA_VENDA" },
      orderBy: { id: "asc" },
    });
    expect(saidas).toHaveLength(2);
    // primeiro o lote que vence antes, ao custo DELE
    expect(saidas[0].quantidade.toString()).toBe("-200");
    expect(saidas[0].custoUnitario.toFixed(2)).toBe("0.20");
    expect(saidas[1].quantidade.toString()).toBe("-150");
    expect(saidas[1].custoUnitario.toFixed(2)).toBe("0.10");
    expect(await saldoInsumo(queijoId)).toBe("150");
  });

  it("saida sem cobertura cria o lote virtual UMA vez e vai a negativo", async () => {
    const { tenantId, queijoId } = await cenario();

    for (let i = 0; i < 2; i++) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(-100), tipo: "SAIDA_VENDA",
        }], { tenantId }));
    }

    const virtuais = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtuais).toHaveLength(1);
    expect(virtuais[0].quantidade.toString()).toBe("-200");
    expect(await saldoInsumo(queijoId)).toBe("-200");
  });

  it("compra posterior NAO abate o lote virtual", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA",
      }], { tenantId }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(1000),
        tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      }], { tenantId }));

    const virtual = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    // permanece negativo: esconder isso apagaria a evidencia da venda sem cobertura
    expect(virtual.quantidade.toString()).toBe("-400");
    expect(await saldoInsumo(queijoId)).toBe("600");
  });

  it("ajuste POSITIVO vai para o lote virtual", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(500), tipo: "AJUSTE_INVENTARIO",
        custoUnitario: D(0),
      }], { tenantId, motivo: "contagem" }));

    const virtual = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtual.quantidade.toString()).toBe("500");
    expect(virtual.validade).toBeNull();
  });

  it("entrada sem custoUnitario e rejeitada com mensagem clara", async () => {
    const { tenantId, queijoId } = await cenario();
    await expect(
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(100), tipo: "ENTRADA_COMPRA",
        }], { tenantId }))
    ).rejects.toThrow(/exige custoUnitario/);
  });

  it("rollback nao deixa lote nem movimento orfao", async () => {
    const { tenantId, queijoId } = await cenario();
    await expect(
      prismaTest.$transaction(async (tx) => {
        await aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(1000),
          tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
        }], { tenantId });
        throw new Error("aborta de proposito");
      })
    ).rejects.toThrow("aborta de proposito");

    expect(await prismaTest.stockLote.count()).toBe(0);
    expect(await prismaTest.stockMovement.count()).toBe(0);
    expect(await prismaTest.stock.count()).toBe(0);
  });

  it("duas transacoes concorrentes no mesmo insumo multi-lote nao perdem update", async () => {
    const { tenantId, queijoId } = await cenario();
    for (const v of ["2026-09-01", "2026-10-01"]) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(300), tipo: "ENTRADA_COMPRA",
          custoUnitario: D("0.05"), validade: new Date(v),
        }], { tenantId }));
    }

    const sair = () => prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA",
      }], { tenantId }), { timeout: 15000 });

    await Promise.all([sair(), sair()]);

    // 600 - 800 = -200: sobra no virtual
    expect(await saldoInsumo(queijoId)).toBe("-200");
    const soma = await prismaTest.$queryRawUnsafe<{ total: string }[]>(`
      SELECT COALESCE(SUM(quantidade),0)::text AS total
      FROM "StockMovement" WHERE "insumoId" = ${queijoId}
    `);
    expect(soma[0].total).toBe("-200.000000");
  });
});
```

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/aplicarMovimentos.test.ts`
Expected: FAIL — a implementação atual não conhece lotes.

- [ ] **Step 3: Reescrever a implementação**

`src/services/estoque/aplicarMovimentos.ts`:

```ts
import { Prisma, TipoMovimento } from "@prisma/client";
import { ordenarFefo, type LoteConsumivel } from "./ordenarFefo";

export type MovimentoInput = {
  insumoId: number;
  quantidade: Prisma.Decimal;      // COM SINAL: negativo = saída
  tipo: TipoMovimento;
  custoUnitario?: Prisma.Decimal;  // obrigatório quando cria lote
  validade?: Date | null;          // só em entrada que cria lote
  loteId?: number;                 // só em estorno: alvo explícito
};

export type OrigemMovimento = {
  tenantId: number;
  orderId?: number;
  userTenantId?: number;
  motivo?: string;
};

const ZERO = new Prisma.Decimal(0);

/** Tipos que CRIAM lote novo. Ajuste positivo NÃO está aqui: vai ao virtual. */
const CRIA_LOTE: TipoMovimento[] = ["ENTRADA_COMPRA", "PRODUCAO_ENTRADA"];

/**
 * Grava movimentos no razão e atualiza os lotes e o agregado, na mesma
 * transação.
 *
 * Quatro caminhos, decididos por tipo e sinal:
 *   1. `loteId` explícito  -> aplica naquele lote (estorno)
 *   2. tipo em CRIA_LOTE   -> cria lote novo
 *   3. positivo, outro tipo-> lote virtual (ajuste sem procedência)
 *   4. negativo            -> consome FEFO, sobra vai ao virtual
 *
 * ORDEM DE TRAVA vs ORDEM DE CONSUMO: os movimentos são processados em ordem
 * crescente de `insumoId` (evita deadlock entre insumos), e dentro de cada
 * insumo TODOS os lotes são travados em ordem de `id` antes de qualquer
 * decisão. O FEFO acontece em memória, sobre linhas já travadas. Travar na
 * ordem do FEFO permitiria duas transações se cruzarem.
 */
export async function aplicarMovimentos(
  tx: Prisma.TransactionClient,
  movimentos: MovimentoInput[],
  origem: OrigemMovimento
): Promise<void> {
  const ordenados = [...movimentos].sort((a, b) => a.insumoId - b.insumoId);

  for (const mov of ordenados) {
    if (mov.loteId !== undefined) {
      await aplicarEmLote(tx, mov, origem, mov.loteId);
    } else if (CRIA_LOTE.includes(mov.tipo)) {
      await criarLoteEMovimento(tx, mov, origem);
    } else if (mov.quantidade.greaterThan(0)) {
      const virtual = await garantirLoteVirtual(tx, mov.insumoId, origem.tenantId);
      await aplicarEmLote(tx, mov, origem, virtual);
    } else {
      await consumirFefo(tx, mov, origem);
    }
    await recalcularAgregado(tx, mov.insumoId, origem.tenantId);
  }
}

/** INSERT ... ON CONFLICT DO NOTHING sobre o índice parcial. Atômico. */
async function garantirLoteVirtual(
  tx: Prisma.TransactionClient, insumoId: number, tenantId: number
): Promise<number> {
  await tx.$executeRaw`
    INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial",
                             quantidade,"custoUnitario",validade,"semOrigem",
                             created_at, updated_at)
    VALUES (${tenantId}, ${insumoId}, 0, 0, 0, NULL, true, NOW(), NOW())
    ON CONFLICT ("insumoId") WHERE "semOrigem" = true DO NOTHING
  `;
  const [linha] = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "StockLote"
    WHERE "insumoId" = ${insumoId} AND "semOrigem" = true
    FOR UPDATE
  `;
  return linha.id;
}

async function criarLoteEMovimento(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento
): Promise<void> {
  if (mov.custoUnitario === undefined) {
    throw new Error(
      `Movimento ${mov.tipo} no insumo ${mov.insumoId} exige custoUnitario.`
    );
  }
  const lote = await tx.stockLote.create({
    data: {
      tenantId: origem.tenantId,
      insumoId: mov.insumoId,
      quantidadeInicial: ZERO,
      quantidade: mov.quantidade,
      custoUnitario: mov.custoUnitario,
      validade: mov.validade ?? null,
      semOrigem: false,
    },
  });
  await gravarMovimento(tx, mov, origem, lote.id, mov.quantidade, mov.custoUnitario);
}

/** Aplica um delta a um lote já existente, travando-o. */
async function aplicarEmLote(
  tx: Prisma.TransactionClient, mov: MovimentoInput,
  origem: OrigemMovimento, loteId: number
): Promise<void> {
  const [lote] = await tx.$queryRaw<{ quantidade: Prisma.Decimal; custoUnitario: Prisma.Decimal }[]>`
    SELECT quantidade, "custoUnitario" FROM "StockLote"
    WHERE id = ${loteId} FOR UPDATE
  `;
  if (!lote) {
    throw new Error(`Lote ${loteId} não encontrado ao aplicar movimento.`);
  }
  const custo = mov.custoUnitario ?? lote.custoUnitario;
  await tx.stockLote.update({
    where: { id: loteId },
    data: { quantidade: lote.quantidade.add(mov.quantidade) },
  });
  await gravarMovimento(tx, mov, origem, loteId, mov.quantidade, custo);
}

async function consumirFefo(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento
): Promise<void> {
  const virtualId = await garantirLoteVirtual(tx, mov.insumoId, origem.tenantId);

  // Trava TODOS os lotes deste insumo, em ordem de id. Ordem consistente
  // entre transações => sem deadlock. O virtual já está travado acima.
  const travados = await tx.$queryRaw<LoteConsumivel[]>`
    SELECT id, quantidade, "custoUnitario", validade, "semOrigem"
    FROM "StockLote"
    WHERE "insumoId" = ${mov.insumoId}
    ORDER BY id
    FOR UPDATE
  `;

  let restante = mov.quantidade.negated();   // positivo: quanto falta consumir

  for (const lote of ordenarFefo(travados)) {
    if (restante.lessThanOrEqualTo(0)) break;
    const tirar = Prisma.Decimal.min(lote.quantidade, restante);
    await tx.stockLote.update({
      where: { id: lote.id },
      data: { quantidade: lote.quantidade.sub(tirar) },
    });
    await gravarMovimento(
      tx, mov, origem, lote.id, tirar.negated(), lote.custoUnitario
    );
    restante = restante.sub(tirar);
  }

  if (restante.greaterThan(0)) {
    // Sem cobertura: o resto vai ao virtual, com custo indefinido (0).
    const [virtual] = await tx.$queryRaw<{ quantidade: Prisma.Decimal }[]>`
      SELECT quantidade FROM "StockLote" WHERE id = ${virtualId}
    `;
    await tx.stockLote.update({
      where: { id: virtualId },
      data: { quantidade: virtual.quantidade.sub(restante) },
    });
    await gravarMovimento(tx, mov, origem, virtualId, restante.negated(), ZERO);
  }
}

async function gravarMovimento(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento,
  loteId: number, quantidade: Prisma.Decimal, custoUnitario: Prisma.Decimal
): Promise<void> {
  const [{ saldo }] = await tx.$queryRaw<{ saldo: Prisma.Decimal }[]>`
    SELECT COALESCE(SUM(quantidade), 0) AS saldo
    FROM "StockLote" WHERE "insumoId" = ${mov.insumoId}
  `;
  await tx.stockMovement.create({
    data: {
      tenantId: origem.tenantId,
      insumoId: mov.insumoId,
      tipo: mov.tipo,
      quantidade,
      custoUnitario,
      saldoApos: saldo,
      loteId,
      orderId: origem.orderId,
      motivo: origem.motivo,
      userTenantId: origem.userTenantId,
    },
  });
}

/** Stock.quantidade é agregado dos lotes — leitura rápida, não fonte de verdade. */
async function recalcularAgregado(
  tx: Prisma.TransactionClient, insumoId: number, tenantId: number
): Promise<void> {
  const [{ total }] = await tx.$queryRaw<{ total: Prisma.Decimal }[]>`
    SELECT COALESCE(SUM(quantidade), 0) AS total
    FROM "StockLote" WHERE "insumoId" = ${insumoId}
  `;
  await tx.stock.upsert({
    where: { insumoId },
    create: { tenantId, insumoId, quantidade: total },
    update: { quantidade: total },
  });
}
```

- [ ] **Step 4: Rodar e verificar que passa**

Run: `npx vitest run src/services/estoque/aplicarMovimentos.test.ts`
Expected: PASS — 8 testes.

Se o teste de concorrência falhar de forma intermitente, **não relaxe a asserção**. Investigue: a causa mais provável é a trava não cobrir todos os lotes.

- [ ] **Step 5: Commit**

```bash
git add src/services/estoque/aplicarMovimentos.ts src/services/estoque/aplicarMovimentos.test.ts
git commit -m "feat: aplicarMovimentos consome lotes em ordem FEFO"
```

---

### Task 4: Estorno por lote

**Files:**
- Modify: `src/services/estoque/estornarPedido.ts`
- Modify: `src/services/estoque/estornarPedido.test.ts`

**Interfaces:**
- Consumes: `aplicarMovimentos` com `MovimentoInput.loteId` (Task 3)
- Produces: `estornarPedido(tx, orderId, tenantId): Promise<void>` — assinatura inalterada

- [ ] **Step 1: Escrever os testes**

Substitua `src/services/estoque/estornarPedido.test.ts`:

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { estornarPedido } from "./estornarPedido";

const D = (n: string | number) => new Prisma.Decimal(n);

/** Venda de 350 atravessando dois lotes: 200 @ 0,20 (vence antes) e 150 @ 0,10. */
async function vendaEmDoisLotes() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const insumo = await prismaTest.insumo.create({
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

  // lote que vence DEPOIS, criado primeiro
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(300), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
    }], { tenantId: tenant.id }));
  // lote que vence ANTES
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(200), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.20"), validade: new Date("2026-09-01"),
    }], { tenantId: tenant.id }));
  // venda: esgota o de 200 e tira 150 do de 300
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(-350), tipo: "SAIDA_VENDA",
    }], { tenantId: tenant.id, orderId: order.id }));

  return { tenantId: tenant.id, insumoId: insumo.id, orderId: order.id };
}

async function saldoPorLote(insumoId: number) {
  const lotes = await prismaTest.stockLote.findMany({
    where: { insumoId }, orderBy: { id: "asc" },
  });
  return lotes.map((l) => l.quantidade.toString());
}

describe("estornarPedido com lotes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("devolve a CADA lote original, com o custo daquele lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    expect(await saldoPorLote(insumoId)).toEqual(["150", "0"]);

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estornos = await prismaTest.stockMovement.findMany({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" }, orderBy: { id: "asc" },
    });
    expect(estornos).toHaveLength(2);
    expect(estornos.every((e) => e.loteId !== null)).toBe(true);
    // cada estorno carrega o custo do lote que foi consumido
    expect(estornos.map((e) => e.custoUnitario.toFixed(2)).sort())
      .toEqual(["0.10", "0.20"]);
    // os dois lotes voltam ao saldo anterior a venda
    expect(await saldoPorLote(insumoId)).toEqual(["300", "200"]);
  });

  it("usa o custo da linha original, nao o custo atual do lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    // compra nova, custo bem diferente, DEPOIS da venda
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.90"), validade: new Date("2027-01-01"),
      }], { tenantId }));

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estornos = await prismaTest.stockMovement.findMany({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" },
    });
    // 0,90 nao pode aparecer: estornar ao custo novo inventaria lucro
    expect(estornos.some((e) => e.custoUnitario.toFixed(2) === "0.90")).toBe(false);
  });

  it("segundo estorno viola a constraint por lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    const depoisDoPrimeiro = await saldoPorLote(insumoId);

    let erro: unknown;
    try {
      await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    } catch (e) { erro = e; }

    expect(erro).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((erro as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
    // nada aplicado pela metade
    expect(await saldoPorLote(insumoId)).toEqual(depoisDoPrimeiro);
  });

  it("pedido sem movimento de venda nao faz nada", async () => {
    const { tenantId } = await vendaEmDoisLotes();
    const fp = await prismaTest.formasPagamento.findFirstOrThrow();
    const vazio = await prismaTest.order.create({
      data: { id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
              shippingPrice: 0, preco: 0, subtotal: 0, status: "preparing",
              origem: "DELIVERY", tempo_estimado: 30 },
    });

    await prismaTest.$transaction((tx) => estornarPedido(tx, vazio.id, tenantId));

    expect(await prismaTest.stockMovement.count({ where: { orderId: vazio.id } })).toBe(0);
  });
});
```

Note que o segundo teste é o que impede a regressão mais caríssima: estornar ao custo atual em vez do custo da linha original inventaria lucro ou prejuízo que nunca aconteceu.

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/estornarPedido.test.ts`
Expected: FAIL — os estornos ainda não carregam `loteId`.

- [ ] **Step 3: Ajustar a implementação**

A mudança é pequena: copiar o `loteId` além do `custoUnitario`.

```ts
export async function estornarPedido(
  tx: Prisma.TransactionClient, orderId: number, tenantId: number
): Promise<void> {
  const vendas = await tx.stockMovement.findMany({
    where: { orderId, tipo: "SAIDA_VENDA" },
  });
  if (vendas.length === 0) return;

  await aplicarMovimentos(
    tx,
    vendas.map((v) => ({
      insumoId: v.insumoId,
      quantidade: v.quantidade.negated(),
      tipo: "ESTORNO_CANCELAMENTO" as const,
      custoUnitario: v.custoUnitario,
      // Devolve ao MESMO lote que foi consumido. Sem isto, o estorno criaria
      // lote novo ou iria ao virtual, e a rastreabilidade se perderia.
      loteId: v.loteId ?? undefined,
    })),
    { tenantId, orderId }
  );
}
```

O `?? undefined` cobre vendas da era pré-lote (`loteId` nulo): elas caem no caminho de ajuste positivo e vão ao virtual, que é o comportamento correto — não existe lote para devolver.

- [ ] **Step 4: Rodar**

Run: `npx vitest run src/services/estoque/estornarPedido.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/estoque/estornarPedido.ts src/services/estoque/estornarPedido.test.ts
git commit -m "feat: estorno devolve aos lotes originais"
```

---

### Task 5: `movimentoController` com validade e lote

**Files:**
- Modify: `src/controllers/movimentoController.ts`
- Modify: `src/controllers/movimentoController.test.ts`

**Interfaces:**
- Consumes: `aplicarMovimentos` (Task 3)
- Produces: `POST /estoque/entrada` aceita `validade` opcional; `custoDaProducao` reescrito sobre lotes

- [ ] **Step 1: `registrarEntrada` aceita validade**

O corpo ganha `validade?: string` (ISO `YYYY-MM-DD`). Valide que é data parseável; se vier presente e inválida, **400 com mensagem clara**, não 500.

Passe `validade: new Date(validade)` ao `aplicarMovimentos`. Ausente vira `null`.

- [ ] **Step 2: `custoDaProducao` lê lotes, não custo médio**

A função hoje lê `Stock.custoMedio`, que deixou de existir. Reescreva para calcular o custo dos insumos consumidos a partir dos lotes que o FEFO consumiria — a média ponderada dos lotes positivos é a aproximação correta e simples:

```ts
async function custoDaProducao(
  tx: Prisma.TransactionClient,
  itens: { insumoId: number; quantidade: Prisma.Decimal }[],
  vezes: Prisma.Decimal,
  rendimento: Prisma.Decimal,
  insumoProduzidoId: number
): Promise<Prisma.Decimal> {
  // Trava o conjunto COMPLETO (consumidos + produzido) em ordem crescente,
  // igualando a ordem que aplicarMovimentos usa depois. Sem isto, a ordem de
  // aquisicao difere e abre deadlock (ver spec §4.1).
  const ids = [...new Set([...itens.map((i) => i.insumoId), insumoProduzidoId])]
    .sort((a, b) => a - b);

  let total = new Prisma.Decimal(0);
  for (const insumoId of ids) {
    const [linha] = await tx.$queryRaw<{ medio: Prisma.Decimal | null }[]>`
      SELECT CASE WHEN SUM(quantidade) > 0
                  THEN SUM(quantidade * "custoUnitario") / SUM(quantidade)
                  ELSE 0 END AS medio
      FROM "StockLote"
      WHERE "insumoId" = ${insumoId} AND quantidade > 0
      FOR UPDATE
    `;
    const item = itens.find((i) => i.insumoId === insumoId);
    if (!item) continue;   // o produzido entra so para travar
    total = total.add(item.quantidade.mul(vezes).mul(linha?.medio ?? 0));
  }

  const rendimentoTotal = rendimento.mul(vezes);
  return rendimentoTotal.isZero() ? new Prisma.Decimal(0) : total.div(rendimentoTotal);
}
```

- [ ] **Step 3: Ajustar os testes existentes**

Os testes que assertavam `Stock.custoMedio` passam a assertar sobre lotes — a coluna não existe mais. Acrescente estes quatro, usando o `mockReq`/`mockRes` que o arquivo já tem:

```ts
async function insumoDeTeste() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { slug: tenant.slug, tenantId: tenant.id, insumoId: insumo.id };
}

it("entrada com validade cria lote com a data", async () => {
  const { slug, insumoId } = await insumoDeTeste();
  const res = mockRes();
  await registrarEntrada(mockReq({
    params: { tenantSlug: slug },
    body: { insumoId, quantidade: "2", fatorConversao: "10000",
            custoTotal: "420.00", validade: "2026-09-15" },
  }), res);

  expect(res.status).toHaveBeenCalledWith(201);
  const lote = await prismaTest.stockLote.findFirstOrThrow({
    where: { insumoId, semOrigem: false },
  });
  expect(lote.quantidade.toString()).toBe("20000");
  expect(lote.custoUnitario.toFixed(3)).toBe("0.021");
  expect(lote.validade?.toISOString().slice(0, 10)).toBe("2026-09-15");
});

it("entrada com validade invalida devolve 400, nao 500", async () => {
  const { slug, insumoId } = await insumoDeTeste();
  const res = mockRes();
  await registrarEntrada(mockReq({
    params: { tenantSlug: slug },
    body: { insumoId, quantidade: "1", fatorConversao: "1",
            custoTotal: "10.00", validade: "isto-nao-e-data" },
  }), res);

  // Data malformada e erro do cliente. Deixar o Date invalido chegar no
  // Prisma produziria 500 e mensagem inutil.
  expect(res.status).toHaveBeenCalledWith(400);
  expect(await prismaTest.stockLote.count({ where: { insumoId } })).toBe(0);
});

it("perda consome o lote que vence primeiro", async () => {
  const { slug, tenantId, insumoId } = await insumoDeTeste();
  // lote que vence DEPOIS, criado primeiro
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId, quantidade: D(300), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
    }], { tenantId }));
  // lote que vence ANTES
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId, quantidade: D(200), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.20"), validade: new Date("2026-09-01"),
    }], { tenantId }));

  const res = mockRes();
  await registrarPerda(mockReq({
    params: { tenantSlug: slug },
    body: { insumoId, quantidade: "50", motivo: "queimou" },
  }), res);

  expect(res.status).toHaveBeenCalledWith(201);
  const perda = await prismaTest.stockMovement.findFirstOrThrow({
    where: { insumoId, tipo: "PERDA" },
  });
  const loteQueVenceAntes = await prismaTest.stockLote.findFirstOrThrow({
    where: { insumoId, validade: new Date("2026-09-01") },
  });
  // o que estraga e o mais velho: a perda sai do lote que vence antes
  expect(perda.loteId).toBe(loteQueVenceAntes.id);
  expect(loteQueVenceAntes.quantidade.toString()).toBe("150");
});

it("ajuste positivo vai ao lote virtual", async () => {
  const { slug, insumoId } = await insumoDeTeste();
  const res = mockRes();
  await registrarAjuste(mockReq({
    params: { tenantSlug: slug },
    body: { insumoId, quantidadeContada: "500", motivo: "contagem mensal" },
  }), res);

  expect(res.status).toHaveBeenCalledWith(201);
  const virtual = await prismaTest.stockLote.findFirstOrThrow({
    where: { insumoId, semOrigem: true },
  });
  // ajuste positivo cria estoque sem procedencia nem validade conhecida
  expect(virtual.quantidade.toString()).toBe("500");
  expect(virtual.validade).toBeNull();
});
```

Se os helpers `mockReq`/`mockRes` do arquivo atual tiverem outra assinatura, adapte as chamadas — mas mantenha as asserções sobre `StockLote` e `StockMovement` exatamente como estão. Asserção sobre o corpo da resposta não prova que o lote certo foi tocado.

- [ ] **Step 4: Rodar a suíte inteira e o typecheck**

```bash
npx vitest run
npx tsc --noEmit
```

- [ ] **Step 5: Commit**

```bash
git add src/controllers/movimentoController.ts src/controllers/movimentoController.test.ts
git commit -m "feat: entrada com validade e custo de producao sobre lotes"
```

---

### Task 6: Reconciliação em três níveis com FULL OUTER JOIN

**Files:**
- Modify: `src/services/estoque/reconciliacao.ts`
- Modify: `src/controllers/estoqueSaudeController.ts`
- Modify: `src/services/estoque/invariante.test.ts`

**Interfaces:**
- Consumes: modelos da Task 1
- Produces:
  - `type Divergencia = { nivel: "LOTE" | "INSUMO" | "RAZAO"; insumoId: number | null; loteId: number | null; nome: string | null; saldo: string; razao: string }`
  - `reconciliar(tenantId: number): Promise<Divergencia[]>`

**⚠️ Os nomes `saldo` e `razao` são obrigatórios, não uma escolha de estilo.**
O frontend já construído (branch `feat/estoque-frontend`) declara
`Divergencia = { insumoId, nome, saldo, razao }` e renderiza essas duas colunas
na tabela de divergências da aba Saúde. Renomeá-los para `esperado`/`encontrado`
quebraria a tela — mesma classe de problema que remover `custoMedio` da resposta.

Semântica em cada nível: `saldo` é o valor **armazenado** (o que a tabela diz),
`razao` é o valor **derivado** (o que a soma diz). `nivel`, `loteId` e o `nome`
nulo são campos **novos**; acrescentar é seguro, renomear não é.

- [ ] **Step 1: Escrever os testes de detecção**

Substitua `src/services/estoque/invariante.test.ts`. Um detector que nunca acusa passa em qualquer suíte — os quatro testes de corrupção são o que dá dentes à reconciliação.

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
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

async function cenarioComEstoque() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(1000),
      tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      validade: new Date("2026-12-01"),
    }], { tenantId: tenant.id }));
  const lote = await prismaTest.stockLote.findFirstOrThrow({
    where: { insumoId: insumo.id, semOrigem: false },
  });
  return { tenantId: tenant.id, insumoId: insumo.id, loteId: lote.id };
}

describe("as tres invariantes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("sobrevive a 300 movimentos aleatorios de todos os tipos", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    const insumos = await Promise.all(
      ["Queijo", "Farinha", "Caixa", "Molho"].map((nome) =>
        prismaTest.insumo.create({
          data: { tenantId: tenant.id, nome, unidadeBase: "g" },
        })));

    const tipos: TipoMovimento[] = [
      "ENTRADA_COMPRA", "SAIDA_VENDA", "PERDA",
      "AJUSTE_INVENTARIO", "PRODUCAO_CONSUMO", "PRODUCAO_ENTRADA",
    ];
    const rand = rng(42);

    for (let i = 0; i < 300; i++) {
      const insumo = insumos[Math.floor(rand() * insumos.length)];
      const tipo = tipos[Math.floor(rand() * tipos.length)];
      const magnitude = D((rand() * 500).toFixed(3));
      const ehEntrada =
        tipo === "ENTRADA_COMPRA" || tipo === "PRODUCAO_ENTRADA" ||
        (tipo === "AJUSTE_INVENTARIO" && rand() > 0.5);

      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: insumo.id,
          quantidade: ehEntrada ? magnitude : magnitude.negated(),
          tipo,
          custoUnitario: D((rand() * 0.1).toFixed(6)),
          validade: rand() > 0.5 ? new Date(2026, 11, 1 + Math.floor(rand() * 28)) : null,
        }], { tenantId: tenant.id, motivo: "teste" }), { timeout: 15000 });
    }

    expect(await reconciliar(tenant.id)).toEqual([]);
  });

  it("detecta lote cuja quantidade nao bate com quantidadeInicial + movimentos", async () => {
    const { tenantId, loteId } = await cenarioComEstoque();
    // StockLote nao tem trigger — so o razao e imutavel.
    await prismaTest.stockLote.update({
      where: { id: loteId }, data: { quantidade: D(999) },
    });
    const divs = await reconciliar(tenantId);
    const lote = divs.find((d) => d.nivel === "LOTE");
    expect(lote).toBeDefined();
    expect(lote!.loteId).toBe(loteId);
    expect(lote!.saldo).toBe("999");
    expect(lote!.razao).toBe("1000");
  });

  it("detecta Stock que nao bate com a soma dos lotes", async () => {
    const { tenantId, insumoId } = await cenarioComEstoque();
    await prismaTest.stock.update({
      where: { insumoId }, data: { quantidade: D(777) },
    });
    const divs = await reconciliar(tenantId);
    expect(divs.some((d) => d.nivel === "INSUMO" && d.insumoId === insumoId)).toBe(true);
  });

  it("detecta LOTE APAGADO — a cegueira que o FULL OUTER JOIN corrige", async () => {
    const { tenantId, loteId } = await cenarioComEstoque();
    // Os movimentos apontam para este lote e sao imutaveis; apagar o lote
    // exige soltar a FK primeiro. Uma query que partisse de FROM "StockLote"
    // reportaria integro, porque a linha sumiu do lado de onde ela parte.
    await prismaTest.$executeRawUnsafe(
      `UPDATE "StockMovement" SET "loteId" = NULL WHERE "loteId" = ${loteId}`
    ).catch(() => { /* o trigger recusa: seguimos pelo caminho abaixo */ });
    await prismaTest.$executeRawUnsafe(
      `ALTER TABLE "StockMovement" DROP CONSTRAINT IF EXISTS "StockMovement_loteId_fkey"`
    );
    await prismaTest.$executeRawUnsafe(`DELETE FROM "StockLote" WHERE id = ${loteId}`);

    const divs = await reconciliar(tenantId);
    expect(divs.some((d) => d.nivel === "LOTE" || d.nivel === "INSUMO")).toBe(true);

    // restaura a FK para nao contaminar os testes seguintes
    await prismaTest.$executeRawUnsafe(
      `ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_loteId_fkey"
       FOREIGN KEY ("loteId") REFERENCES "StockLote"(id) ON DELETE SET NULL ON UPDATE CASCADE`
    );
  });

  it("detecta Stock APAGADO", async () => {
    const { tenantId, insumoId } = await cenarioComEstoque();
    await prismaTest.stock.delete({ where: { insumoId } });
    const divs = await reconciliar(tenantId);
    expect(divs.some((d) => d.nivel === "INSUMO" || d.nivel === "RAZAO")).toBe(true);
  });
});
```

**Se a manipulação de FK no teste do lote apagado se mostrar frágil no seu ambiente**, substitua por um caminho equivalente que produza o mesmo estado (lote ausente com movimentos apontando para ele) e **descreva o que fez no relatório**. O que não vale é remover o teste: ele é o único que prova que a cegueira documentada foi corrigida.

- [ ] **Step 2: Rodar e verificar que falha**

Run: `npx vitest run src/services/estoque/invariante.test.ts`
Expected: FAIL — a query atual não conhece lotes nem usa `FULL OUTER JOIN`.

- [ ] **Step 3: Reescrever `reconciliar`**

Três queries, uma por nível, cada uma com `FULL OUTER JOIN` para pegar linha ausente em qualquer lado. Concatene os resultados.

```
Nível LOTE:   lote.quantidade == lote.quantidadeInicial + SUM(mov onde loteId = lote.id)
Nível INSUMO: Stock.quantidade == SUM(lote.quantidade do insumo)
Nível RAZAO:  Stock.quantidade == SUM(todos os movimentos do insumo)
```

**A invariante RAZAO parece redundante e não é.** Ela decorre das outras duas
*desde que* `SUM(quantidadeInicial)` seja igual à soma dos movimentos com
`loteId` nulo — e nada mais verifica essa igualdade. Se a migração calculou um
`quantidadeInicial` errado, LOTE e INSUMO fecham e só RAZAO acusa. **Não a
remova.** (Spec §5.)

Comparação **exata**, sem tolerância. As colunas são `numeric`; um epsilon
esconderia divergência real menor que ele.

- [ ] **Step 4: Ajustar o controller de saúde**

`getReconciliacao` devolve as divergências agrupadas por nível, para que a
mensagem diga **onde** está o problema. Mantenha: 200 quando íntegro, 409 quando
há divergência, e **nenhum caminho de escrita em `Stock` ou `StockLote`** — a
reconciliação reporta, nunca conserta.

- [ ] **Step 5: Rodar**

```bash
npx vitest run
npx tsc --noEmit
```

- [ ] **Step 6: Commit**

```bash
git add src/services/estoque/reconciliacao.ts src/controllers/estoqueSaudeController.ts src/services/estoque/invariante.test.ts
git commit -m "feat: reconciliacao em tres niveis com full outer join"
```

---

### Task 7: Aposentar `custoMedio` e derivá-lo na API

**Files:**
- Delete: `src/services/estoque/custoMedio.ts`
- Delete: `src/services/estoque/custoMedio.test.ts`
- Modify: `src/controllers/insumoController.ts`

**Interfaces:**
- Consumes: modelos da Task 1
- Produces: `listarInsumos` continua devolvendo `custoMedio` como string, agora **derivado dos lotes**

- [ ] **Step 1: Derivar `custoMedio` no `listarInsumos`**

A coluna não existe mais, mas o campo da resposta **permanece** — o frontend já
construído o lê, e removê-lo quebraria a tela entre os blocos deste projeto.

Calcule em SQL, sobre lotes de quantidade positiva:

```sql
SELECT i.id,
       COALESCE(s.quantidade, 0)::text AS quantidade,
       CASE WHEN COALESCE(SUM(l.quantidade), 0) > 0
            THEN (SUM(l.quantidade * l."custoUnitario") / SUM(l.quantidade))::text
            ELSE '0' END AS "custoMedio"
FROM "Insumo" i
LEFT JOIN "Stock" s ON s."insumoId" = i.id
LEFT JOIN "StockLote" l ON l."insumoId" = i.id AND l.quantidade > 0
WHERE i."tenantId" = $1
GROUP BY i.id, s.quantidade
```

Acrescente também `tipo` e `codigo` à resposta — os campos existem desde a Task 1
e o bloco 3 vai consumi-los.

- [ ] **Step 2: Apagar o custo médio ponderado**

```bash
rm src/services/estoque/custoMedio.ts src/services/estoque/custoMedio.test.ts
```

Com lote, o custo da saída é o custo real do lote consumido. A função não tem
chamador — deixá-la no repo faria alguém encontrá-la depois e supor que ainda
vale.

- [ ] **Step 3: Encontrar os call sites órfãos**

Run: `npx tsc --noEmit`
Expected: erros apontando cada lugar que ainda importa `calcularCustoMedio` ou lê `Stock.custoMedio`. Corrija cada um. O typecheck é a ferramenta certa aqui — não confie em grep.

- [ ] **Step 4: Rodar a suíte inteira**

```bash
npx vitest run
npx tsc --noEmit
```

Expected: tudo passando, nenhum arquivo de teste referenciando `custoMedio.ts`.

- [ ] **Step 5: Commit**

```bash
git add -u src/
git commit -m "chore: aposenta custo medio ponderado e deriva custoMedio dos lotes"
```

---

### Task 8: Verificação ponta a ponta

Nenhum código de feature. Esta task existe porque teste de unidade não prova que o pedido real ainda funciona depois de reescrever o núcleo do estoque.

**Files:** nenhum (correções pontuais, se houver, entram como commit `fix:`)

- [ ] **Step 1: Subir o backend**

```bash
npm run dev    # porta 9000
```

Se a porta já estiver ocupada, use o servidor que está lá.

- [ ] **Step 2: Percorrer o fluxo**

Login em `POST /admin/signin` com `admin@bevon.com.br` / `admin123` (campo `senha`, não `password`), tenant `jamal-buurger`. Depois:

1. Criar insumo em `g`.
2. **Duas** entradas com validades diferentes — a segunda vencendo antes.
3. `GET /admin/jamal-buurger/insumos` — conferir o saldo somado e o `custoMedio` derivado.
4. Cadastrar ficha num produto consumindo esse insumo.
5. Fazer um pedido pela API pública de pedidos.
6. `GET /admin/jamal-buurger/estoque/movimentos` — conferir que a saída consumiu **o lote que vence antes**, com o custo daquele lote.
7. Cancelar o pedido (`PUT /:tenantSlug/orders/:orderId/status` com `cancelled`) e conferir que o estorno voltou **ao mesmo lote**.
8. `GET /admin/jamal-buurger/estoque/reconciliacao` — deve dar 200 com íntegro.

- [ ] **Step 3: Registrar o resultado**

Divergência entre o esperado acima e o observado é bug a corrigir, não observação a arquivar. Se o bug for de frontend, **não corrija** — é outro repo e outra branch; registre.

Anote no relatório o resíduo que ficou no banco de dev: o razão é append-only e não pode ser apagado.

- [ ] **Step 4: Commit (se houve correção)**

```bash
git add -u src/
git commit -m "fix: ajustes encontrados na verificacao ponta a ponta"
```

---

## Cobertura da spec

| Seção da spec | Task |
|---|---|
| §1.2 O que sai de cena | 7 |
| §3 Modelo de dados | 1 |
| §4.1 Colisão trava vs consumo | 3 (implementação), 5 (`custoDaProducao`) |
| §4.2 Ordem FEFO | 2 |
| §4.3 Lote virtual, inclusive positivo | 2 (ordenação), 3 (criação e uso) |
| §4.4 Cada tipo de movimento | 3, 5 |
| §4.5 Estorno e idempotência | 4 |
| §5 As três invariantes | 6 |
| §5.1 Cegueira da reconciliação | 6 |
| §6 Migração e ordem das operações | 1 |
| §7 Testes | 1-6, e 8 para o ponta a ponta |
| Decisão de plano: `custoMedio` derivado | 7 |
