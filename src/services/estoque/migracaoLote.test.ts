import { describe, it, expect, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { prismaTest } from "../../test/db";
import { reconciliar } from "./reconciliacao";

/**
 * Cria a própria linha para o teste de imutabilidade, sem depender de
 * movimentos deixados por outros arquivos de teste (que podem já ter sido
 * truncados). Não usa limparEstoque(): este arquivo não pode truncar nada,
 * porque os outros testes daqui verificam o estado que a migração deixou.
 */
async function criarMovimentoProprio() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-migracao-lote" },
    update: {},
    create: {
      slug: "test-migracao-lote",
      nome: "Test Migracao Lote",
      main_color: "#000000",
      OnClose: false,
    },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: `Insumo Migracao ${Date.now()}`, unidadeBase: "g" },
  });
  return prismaTest.stockMovement.create({
    data: {
      tenantId: tenant.id,
      insumoId: insumo.id,
      tipo: "ENTRADA_COMPRA",
      quantidade: new Prisma.Decimal(100),
      custoUnitario: new Prisma.Decimal("0.05"),
      saldoApos: new Prisma.Decimal(100),
    },
  });
}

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

  it("o razao permanece imutavel: UPDATE de loteId e recusado pelo trigger", async () => {
    const mov = await criarMovimentoProprio();

    // loteId ja nasce nulo (a migracao nao pode ter feito backfill, porque
    // isto e proibido) — o trigger append-only tem que recusar o UPDATE
    // mesmo assim, incondicionalmente, mesmo escrevendo o mesmo valor NULL.
    await expect(
      prismaTest.$executeRawUnsafe(
        `UPDATE "StockMovement" SET "loteId" = NULL WHERE id = ${mov.id}`
      )
    ).rejects.toThrow(/append-only/i);
  });

  it("nenhum lote com saldo negativo ficou marcado como lote real", async () => {
    // Saldo negativo pre-existente e deficit sem cobertura: tem que virar
    // (ou já nascer) lote "sem origem", nunca um lote real com custo 0.
    const negativosReais = await prismaTest.$queryRawUnsafe<
      { id: number; insumoId: number; quantidade: string }[]
    >(`
      SELECT id, "insumoId", quantidade::text FROM "StockLote"
      WHERE quantidade < 0 AND "semOrigem" = false
    `);
    expect(negativosReais).toEqual([]);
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

/**
 * ======================================================================
 * O PASSO DE DADOS DA MIGRAÇÃO, testado de verdade (não contra 0 linhas)
 * ======================================================================
 *
 * `foxdelivery_test` é construído por `prisma migrate deploy` sobre um
 * banco VAZIO (globalSetup) — o INSERT de 20260827115615 e o UPDATE de
 * 20260827121000 rodam sobre zero linhas de "Stock", então os testes no
 * describe acima passam sem checar nada de fato: `invariante 3` (RAZAO —
 * ver reconciliacao.ts) é a única que provaria um erro de cálculo aqui, e
 * nada neste arquivo, até agora, chegava perto de exercitá-la.
 *
 * A ARMADILHA: reescrever o SQL da migração à mão dentro de um teste só
 * provaria que a reescrita funciona — não que a migração real, no arquivo
 * real, faz a coisa certa (um edit no arquivo real nunca quebraria esse
 * teste). Por isso este bloco executa o ARQUIVO real, com a ferramenta
 * real (`prisma migrate deploy`, o mesmo binário que `globalSetup.ts`
 * usa), contra um banco cujo schema é reconstruído, migration por
 * migration, até o ponto EXATO anterior a cada uma das duas migrações
 * sob teste — nunca uma cópia colada à mão do SQL.
 *
 * Mecânica:
 *   1. Banco Postgres novo e vazio, próprio deste teste (nunca toca
 *      `foxdelivery` nem `foxdelivery_test`).
 *   2. `prisma migrate deploy` de verdade, com uma pasta de migrations
 *      TEMPORÁRIA contendo só as migrations ANTERIORES a
 *      20260827115615_estoque_lote (copiadas de prisma/migrations, sem
 *      edição) — isso reproduz o schema EXATO de antes da migração de
 *      lote: Stock ainda tem custoMedio, StockMovement ainda não tem
 *      loteId, StockLote ainda não existe.
 *   3. Semeia um estado GENUINAMENTE pré-lote nesse schema intermediário,
 *      via SQL cru (o Prisma Client deste processo é gerado contra o
 *      schema ATUAL — StockLote, loteId — e não bate com o schema
 *      intermediário, então .create() tipado não serve aqui): um insumo
 *      com saldo positivo e um com saldo negativo pré-existente, cada um
 *      com um ledger completo de StockMovement (sem loteId — a coluna
 *      não existe ainda) e NENHUM StockLote.
 *   4. Copia 20260827115615_estoque_lote para a pasta temporária e roda
 *      `prisma migrate deploy` de novo — só a migration nova é aplicada,
 *      e o INSERT dela roda contra as linhas semeadas no passo 3.
 *      Verifica o StockLote resultante para os dois insumos.
 *   5. Copia 20260827121000_estoque_lote_negativo_virtual e roda de novo
 *      — verifica que o lote do insumo negativo vira semOrigem=true, sem
 *      mexer no saldo.
 *   6. Replica os valores EXATOS que a migração produziu (lidos do banco
 *      temporário no passo 4/5, nunca recalculados por este teste) para
 *      dentro de `foxdelivery_test` — um tenant/insumos próprios, nunca
 *      TRUNCATE (este arquivo não pode, ver comentário no topo) — e
 *      chama a `reconciliar()` DE VERDADE. Isso prova que o resultado da
 *      migração fecha as três invariantes (a invariante 3/RAZAO em
 *      particular, a única que um `quantidadeInicial` errado quebraria),
 *      não só que os números batem com o que este teste esperava.
 *
 * O banco temporário é dropado no fim (afterAll, com WITH FORCE — não há
 * conexões residuais esperadas, mas por segurança contra uma execução
 * anterior interrompida).
 */

const TEMP_DB = "foxdelivery_migracao_passo_dados_test";
function tempDbUrl(): string {
  return `postgresql://foxdelivery:foxdelivery_dev@localhost:5432/${TEMP_DB}?schema=public`;
}

const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "prisma", "migrations");
const MIGRACAO_LOTE = "20260827115615_estoque_lote";
const MIGRACAO_NEGATIVO = "20260827121000_estoque_lote_negativo_virtual";

/**
 * Le a migration ja com a quebra de linha normalizada.
 *
 * O repositorio guarda esses .sql com LF, mas o Git no Windows costuma vir
 * com core.autocrlf=true e grava CRLF em disco. As asercoes abaixo comparam
 * o SQL byte a byte, entao sem isto o mesmo commit passa no Linux e falha no
 * Windows — e falha reclamando de um texto que parece identico na tela.
 *
 * Normalizar aqui, e nao no arquivo, e de proposito: o Prisma guarda um
 * checksum do conteudo de cada migration aplicada e recusa rodar se o byte
 * mudar. Converter o arquivo travaria o `migrate deploy` em todo banco que
 * ja tivesse aquela migration, producao inclusive.
 */
function lerMigracao(pasta: string): string {
  return fs
    .readFileSync(path.join(MIGRATIONS_DIR, pasta, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n");
}

/** Nomes de pasta de migration, em ordem cronológica — o prefixo de
 * timestamp garante que ordem lexicográfica == ordem cronológica. */
function todasAsMigrations(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((n) => fs.statSync(path.join(MIGRATIONS_DIR, n)).isDirectory())
    .sort();
}

/** Cópia recursiva manual — `fs.cpSync` (Node 24 nesta máquina) trava o
 * processo sem lançar exceção nem imprimir nada ao copiar estas pastas
 * (reproduzido isoladamente antes de escrever este workaround); readdir
 * + mkdir + copyFile não tem o mesmo problema. */
function copiarDiretorio(de: string, para: string): void {
  fs.mkdirSync(para, { recursive: true });
  for (const entrada of fs.readdirSync(de, { withFileTypes: true })) {
    const origem = path.join(de, entrada.name);
    const destino = path.join(para, entrada.name);
    if (entrada.isDirectory()) copiarDiretorio(origem, destino);
    else fs.copyFileSync(origem, destino);
  }
}

/** Copia as migrations pedidas (por nome de pasta, sem editar nada) para
 * a pasta de migrations temporária e roda `prisma migrate deploy` DE
 * VERDADE contra TEMP_DB. Chamadas repetidas só aplicam o que ainda não
 * tinha sido copiado/aplicado — é assim que o teste avança passo a passo
 * pela história real das migrations. */
function aplicarMigrations(tempMigrationsDir: string, nomes: string[]): void {
  for (const nome of nomes) {
    const alvo = path.join(tempMigrationsDir, nome);
    if (fs.existsSync(alvo)) continue;
    copiarDiretorio(path.join(MIGRATIONS_DIR, nome), alvo);
  }
  const tempSchema = path.join(path.dirname(tempMigrationsDir), "schema.prisma");
  execSync(`npx prisma migrate deploy --schema "${tempSchema}"`, {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: tempDbUrl() },
    stdio: "pipe",
  });
}

describe("migração para lote — passo de dados, contra um schema intermediário real", () => {
  afterAll(async () => {
    await prismaTest.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
  });

  it(
    "o INSERT de 20260827115615 calcula quantidadeInicial/quantidade/custoUnitario certos, " +
      "e o UPDATE de 20260827121000 converte saldo negativo pre-existente em lote sem origem",
    async () => {
      // 0. PIN: confere que os arquivos reais ainda contêm exatamente as
      // instruções que este teste está prestes a executar via `prisma
      // migrate deploy` — se alguém editar o INSERT ou o UPDATE, esta
      // asserção quebra e força uma atualização deliberada deste teste,
      // em vez de deixar o teste divergir em silêncio do que roda de
      // verdade em produção.
      const sqlDaMigracaoLote = lerMigracao(MIGRACAO_LOTE);
      expect(sqlDaMigracaoLote).toContain(
        'INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial","quantidade",\n' +
          '                         "custoUnitario","validade","semOrigem","created_at","updated_at")\n' +
          'SELECT s."tenantId", s."insumoId", s.quantidade, s.quantidade,\n' +
          '       s."custoMedio", NULL, false, NOW(), NOW()\n' +
          'FROM "Stock" s\n' +
          "WHERE s.quantidade <> 0;"
      );
      const sqlDoNegativo = lerMigracao(MIGRACAO_NEGATIVO);
      expect(sqlDoNegativo).toContain(
        'UPDATE "StockLote"\n' +
          'SET "semOrigem" = true\n' +
          "WHERE quantidade < 0\n" +
          '  AND "semOrigem" = false\n' +
          "  AND NOT EXISTS (\n" +
          '    SELECT 1 FROM "StockLote" v\n' +
          '    WHERE v."insumoId" = "StockLote"."insumoId" AND v."semOrigem" = true\n' +
          "  );"
      );

      // 1. Banco novo, vazio, próprio deste teste.
      await prismaTest.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
      await prismaTest.$executeRawUnsafe(`CREATE DATABASE "${TEMP_DB}"`);

      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "migracao-lote-passo-"));
      const tempMigrationsDir = path.join(tempRoot, "migrations");
      fs.mkdirSync(tempMigrationsDir);
      fs.copyFileSync(
        path.join(MIGRATIONS_DIR, "migration_lock.toml"),
        path.join(tempMigrationsDir, "migration_lock.toml")
      );
      fs.copyFileSync(
        path.join(REPO_ROOT, "prisma", "schema.prisma"),
        path.join(tempRoot, "schema.prisma")
      );

      const todas = todasAsMigrations();
      const idxLote = todas.indexOf(MIGRACAO_LOTE);
      const idxNegativo = todas.indexOf(MIGRACAO_NEGATIVO);
      expect(idxLote).toBeGreaterThan(0);
      expect(idxNegativo).toBeGreaterThan(idxLote);
      const anteriores = todas.slice(0, idxLote);

      // 2. Schema EXATO de antes da migração de lote (confirmado por
      // introspecção manual ao escrever este teste: Tenant/Insumo/Stock/
      // StockMovement têm exatamente as colunas usadas abaixo neste ponto
      // da história — StockMovement sem loteId, Stock com custoMedio).
      aplicarMigrations(tempMigrationsDir, anteriores);

      const temp = new PrismaClient({ datasources: { db: { url: tempDbUrl() } } });
      try {
        // 3. Semeia estado GENUINAMENTE pré-lote, via SQL cru.
        const [{ id: tenantId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
          INSERT INTO "Tenant" (slug, nome, main_color, "OnClose", updated_at)
          VALUES ('test-migracao-passo', 'T', '#000', false, NOW())
          RETURNING id
        `);

        // insumoPositivo: saldo positivo, ledger completo (loteId nao
        // existe ainda nesta versao da tabela).
        const [{ id: insumoPositivoId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
          INSERT INTO "Insumo" ("tenantId", nome, "unidadeBase", updated_at)
          VALUES (${tenantId}, 'Positivo', 'g', NOW()) RETURNING id
        `);
        await temp.$executeRawUnsafe(`
          INSERT INTO "Stock" ("tenantId", "insumoId", quantidade, "custoMedio", updated_at)
          VALUES (${tenantId}, ${insumoPositivoId}, 700, 0.12, NOW())
        `);
        await temp.$executeRawUnsafe(`
          INSERT INTO "StockMovement" ("tenantId", "insumoId", tipo, quantidade,
            "custoUnitario", "saldoApos")
          VALUES
            (${tenantId}, ${insumoPositivoId}, 'ENTRADA_COMPRA', 1000, 0.12, 1000),
            (${tenantId}, ${insumoPositivoId}, 'SAIDA_VENDA', -400, 0.12, 600),
            (${tenantId}, ${insumoPositivoId}, 'AJUSTE_INVENTARIO', 100, 0.12, 700)
        `);

        // insumoNegativo: saldo negativo (deficit sem cobertura pre-existente).
        const [{ id: insumoNegativoId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
          INSERT INTO "Insumo" ("tenantId", nome, "unidadeBase", updated_at)
          VALUES (${tenantId}, 'Negativo', 'g', NOW()) RETURNING id
        `);
        await temp.$executeRawUnsafe(`
          INSERT INTO "Stock" ("tenantId", "insumoId", quantidade, "custoMedio", updated_at)
          VALUES (${tenantId}, ${insumoNegativoId}, -50, 0.30, NOW())
        `);
        await temp.$executeRawUnsafe(`
          INSERT INTO "StockMovement" ("tenantId", "insumoId", tipo, quantidade,
            "custoUnitario", "saldoApos")
          VALUES
            (${tenantId}, ${insumoNegativoId}, 'ENTRADA_COMPRA', 100, 0.30, 100),
            (${tenantId}, ${insumoNegativoId}, 'SAIDA_VENDA', -150, 0.30, -50)
        `);

        // 4. Roda a migration de lote DE VERDADE. O INSERT dela lê "Stock"
        // AGORA, com as duas linhas semeadas acima.
        aplicarMigrations(tempMigrationsDir, [MIGRACAO_LOTE]);

        const lotesAposLote = await temp.$queryRawUnsafe<
          {
            id: number;
            insumoId: number;
            quantidadeInicial: string;
            quantidade: string;
            custoUnitario: string;
            semOrigem: boolean;
          }[]
        >(`
          SELECT id, "insumoId", "quantidadeInicial"::text, quantidade::text,
                 "custoUnitario"::text, "semOrigem"
          FROM "StockLote" ORDER BY "insumoId"
        `);
        expect(lotesAposLote).toHaveLength(2);

        const lotePositivo = lotesAposLote.find((l) => l.insumoId === insumoPositivoId)!;
        expect(lotePositivo.quantidadeInicial).toBe("700.000000");
        expect(lotePositivo.quantidade).toBe("700.000000");
        expect(lotePositivo.custoUnitario).toBe("0.120000");
        expect(lotePositivo.semOrigem).toBe(false);

        const loteNegativo = lotesAposLote.find((l) => l.insumoId === insumoNegativoId)!;
        expect(loteNegativo.quantidadeInicial).toBe("-50.000000");
        expect(loteNegativo.quantidade).toBe("-50.000000");
        expect(loteNegativo.custoUnitario).toBe("0.300000");
        // Antes de 20260827121000, o INSERT sozinho NAO marca semOrigem —
        // este momento intermediário é o que prova que o UPDATE seguinte
        // faz trabalho de verdade (não é redundante com o INSERT).
        expect(loteNegativo.semOrigem).toBe(false);

        // 5. Roda a migration do negativo->virtual DE VERDADE.
        aplicarMigrations(tempMigrationsDir, [MIGRACAO_NEGATIVO]);

        const loteNegativoDepois = await temp.$queryRawUnsafe<
          {
            quantidadeInicial: string;
            quantidade: string;
            custoUnitario: string;
            semOrigem: boolean;
          }[]
        >(`
          SELECT "quantidadeInicial"::text, quantidade::text, "custoUnitario"::text, "semOrigem"
          FROM "StockLote" WHERE id = ${loteNegativo.id}
        `);
        expect(loteNegativoDepois).toHaveLength(1);
        expect(loteNegativoDepois[0].semOrigem).toBe(true);
        // saldo e origem inalterados — só o flag muda.
        expect(loteNegativoDepois[0].quantidadeInicial).toBe("-50.000000");
        expect(loteNegativoDepois[0].quantidade).toBe("-50.000000");

        const negativosAindaReais = await temp.$queryRawUnsafe<{ n: string }[]>(`
          SELECT COUNT(*)::text AS n FROM "StockLote"
          WHERE quantidade < 0 AND "semOrigem" = false
        `);
        expect(negativosAindaReais[0].n).toBe("0");

        // 6. Replica os valores EXATOS (lidos do banco temporário acima,
        // nunca recalculados aqui) para dentro de foxdelivery_test, e
        // chama a reconciliar() DE VERDADE.
        const tenant = await prismaTest.tenant.create({
          data: {
            slug: `test-migracao-passo-${Date.now()}`,
            nome: "T",
            main_color: "#000",
            OnClose: false,
          },
        });
        const cenarios = [
          {
            nome: "Positivo",
            lote: lotePositivo,
            movimentos: [
              { tipo: "ENTRADA_COMPRA" as const, quantidade: "1000", saldoApos: "1000" },
              { tipo: "SAIDA_VENDA" as const, quantidade: "-400", saldoApos: "600" },
              { tipo: "AJUSTE_INVENTARIO" as const, quantidade: "100", saldoApos: "700" },
            ],
          },
          {
            nome: "Negativo",
            lote: loteNegativoDepois[0],
            movimentos: [
              { tipo: "ENTRADA_COMPRA" as const, quantidade: "100", saldoApos: "100" },
              { tipo: "SAIDA_VENDA" as const, quantidade: "-150", saldoApos: "-50" },
            ],
          },
        ];
        for (const cenario of cenarios) {
          const insumo = await prismaTest.insumo.create({
            data: { tenantId: tenant.id, nome: cenario.nome, unidadeBase: "g" },
          });
          await prismaTest.stock.create({
            data: {
              tenantId: tenant.id,
              insumoId: insumo.id,
              quantidade: new Prisma.Decimal(cenario.lote.quantidade),
            },
          });
          await prismaTest.stockLote.create({
            data: {
              tenantId: tenant.id,
              insumoId: insumo.id,
              quantidadeInicial: new Prisma.Decimal(cenario.lote.quantidadeInicial),
              quantidade: new Prisma.Decimal(cenario.lote.quantidade),
              custoUnitario: new Prisma.Decimal(cenario.lote.custoUnitario),
              semOrigem: cenario.nome === "Negativo",
            },
          });
          for (const m of cenario.movimentos) {
            await prismaTest.stockMovement.create({
              data: {
                tenantId: tenant.id,
                insumoId: insumo.id,
                tipo: m.tipo,
                quantidade: new Prisma.Decimal(m.quantidade),
                custoUnitario: new Prisma.Decimal(cenario.lote.custoUnitario),
                saldoApos: new Prisma.Decimal(m.saldoApos),
              },
            });
          }
        }

        expect(await reconciliar(tenant.id)).toEqual([]);
      } finally {
        await temp.$disconnect();
        fs.rmSync(tempRoot, { recursive: true, force: true });
      }
    },
    60000
  );
});
