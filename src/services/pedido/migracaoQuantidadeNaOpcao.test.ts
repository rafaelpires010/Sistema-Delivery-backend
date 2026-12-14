import { describe, it, expect, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { execSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { prismaTest } from "../../test/db";

/**
 * ======================================================================
 * A LIGACAO linha-do-pedido <-> opcao, com quantidade e preco congelado
 * ======================================================================
 *
 * O que esta sendo preso aqui:
 *
 *  1. A tabela "Order_Product_Complement" existe, com `quantidade` DEFAULT
 *     1, `preco_unitario` NOT NULL, e par (linha, opcao) UNICO.
 *  2. A junção implicita antiga ("_ComplementToOrder_Product") CONTINUA de
 *     pe — o backend sobe antes da loja (desenho §7.6) e num deploy rolante
 *     instancias antigas ainda escrevem nela.
 *  3. O BACKFILL: quantidade = 1 e
 *     preco_unitario = COALESCE("Complement"."precoNoGrupo","Product"."preco")
 *     NESSA ordem — `precoNoGrupo` nulo herda o preco do produto, e
 *     `precoNoGrupo` ZERO (opcao inclusa no combo) sobrevive como zero.
 *     Invertida a COALESCE, pedidos ja fechados seriam re-precificados.
 *  4. Cada ligacao cai na SUA linha de pedido, da SUA loja — nada de
 *     produto cartesiano entre lojas.
 *
 * O Prisma Client deste processo nao conhece "Order_Product_Complement"
 * (`prisma generate` nao roda nesta maquina: o DLL do query engine fica
 * travado), entao tudo que toca a tabela nova e feito em SQL cru. Isso e
 * uma limitacao de ferramenta, nao de cobertura: SQL cru ve a tabela real.
 */

const TABELA = "Order_Product_Complement";
const TABELA_LEGADO = "_ComplementToOrder_Product";
const MIGRACAO = "20261206120000_quantidade_na_opcao_do_pedido";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "prisma", "migrations");

/**
 * Le a migration com a quebra de linha normalizada: o repositorio guarda os
 * .sql com LF, mas o Git no Windows costuma gravar CRLF em disco, e a
 * comparacao byte a byte abaixo falharia reclamando de um texto que parece
 * identico na tela. (Mesmo motivo de `lerMigracao` em migracaoLote.test.ts.)
 */
function lerMigracao(pasta: string): string {
  return fs
    .readFileSync(path.join(MIGRATIONS_DIR, pasta, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n");
}

/** Nomes de pasta de migration em ordem cronologica — o prefixo de
 * timestamp garante que ordem lexicografica == ordem cronologica. */
function todasAsMigrations(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((n) => fs.statSync(path.join(MIGRATIONS_DIR, n)).isDirectory())
    .sort();
}

/** Copia recursiva manual — `fs.cpSync` trava o processo nesta maquina ao
 * copiar estas pastas (ver o mesmo workaround em migracaoLote.test.ts). */
function copiarDiretorio(de: string, para: string): void {
  fs.mkdirSync(para, { recursive: true });
  for (const entrada of fs.readdirSync(de, { withFileTypes: true })) {
    const origem = path.join(de, entrada.name);
    const destino = path.join(para, entrada.name);
    if (entrada.isDirectory()) copiarDiretorio(origem, destino);
    else fs.copyFileSync(origem, destino);
  }
}

// ======================================================================
// 1) O ESTADO QUE A MIGRACAO DEIXOU no banco de teste
// ======================================================================

/** Cria um pedido de uma linha so, proprio deste arquivo (nunca TRUNCATE:
 * outros arquivos dependem do que esta no banco). Devolve o id da linha e
 * o de duas opcoes utilizaveis. */
async function criarLinhaDePedido(sufixo: string) {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: `test-qtd-opcao-${sufixo}` },
    update: {},
    create: {
      slug: `test-qtd-opcao-${sufixo}`,
      nome: "Test Qtd Opcao",
      main_color: "#000000",
      OnClose: false,
    },
  });
  const categoria = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: `Cat ${sufixo} ${Date.now()}` },
  });
  const produto = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Pizza", preco: 50 },
  });
  const adicional = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Bacon", preco: 7 },
  });
  const outroAdicional = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Cheddar", preco: 5 },
  });
  const grupo = await prismaTest.complements.create({
    data: { id_tenant: tenant.id, nome: "Adicionais" },
  });
  const opcaoA = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: adicional.id },
  });
  const opcaoB = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: outroAdicional.id },
  });
  const fp = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: `Dinheiro ${sufixo} ${Date.now()}`, tipo: "dinheiro" },
  });
  const order = await prismaTest.order.create({
    data: {
      id_tenant: tenant.id,
      formaPagamentoId: fp.id,
      troco: 0,
      shippingPrice: 0,
      preco: 50,
      subtotal: 50,
      status: "preparing",
      origem: "DELIVERY",
      tempo_estimado: 30,
    },
  });
  const linha = await prismaTest.order_Product.create({
    data: {
      id_order: order.id,
      id_produto: produto.id,
      nome_produto: "Pizza",
      preco_produto: 50,
      quantidade: 1,
    },
  });
  return { linhaId: linha.id, opcaoAId: opcaoA.id, opcaoBId: opcaoB.id };
}

describe("ligacao explicita pedido<->opcao: o que a migracao deixou no banco", () => {
  it("a tabela existe com quantidade DEFAULT 1 e preco_unitario NOT NULL", async () => {
    const cols = await prismaTest.$queryRawUnsafe<
      { column_name: string; data_type: string; is_nullable: string; column_default: string | null }[]
    >(`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_name = '${TABELA}'
      ORDER BY column_name
    `);
    const porNome = Object.fromEntries(cols.map((c) => [c.column_name, c]));

    expect(Object.keys(porNome).sort()).toEqual([
      "id",
      "id_complement",
      "id_order_product",
      "preco_unitario",
      "quantidade",
    ]);
    expect(porNome["quantidade"].is_nullable).toBe("NO");
    expect(porNome["quantidade"].column_default).toBe("1");
    expect(porNome["preco_unitario"].is_nullable).toBe("NO");
    expect(porNome["preco_unitario"].data_type).toBe("double precision");
  });

  it("quem grava sem dizer a quantidade grava UMA unidade, nao zero", async () => {
    const { linhaId, opcaoAId } = await criarLinhaDePedido("default");
    await prismaTest.$executeRawUnsafe(`
      INSERT INTO "${TABELA}" ("id_order_product", "id_complement", "preco_unitario")
      VALUES (${linhaId}, ${opcaoAId}, 7)
    `);
    const [linha] = await prismaTest.$queryRawUnsafe<{ quantidade: number }[]>(`
      SELECT quantidade FROM "${TABELA}" WHERE "id_order_product" = ${linhaId}
    `);
    expect(linha.quantidade).toBe(1);
  });

  it("a mesma opcao nao pode aparecer duas vezes na mesma linha — e com quantidade", async () => {
    const { linhaId, opcaoAId, opcaoBId } = await criarLinhaDePedido("unico");
    await prismaTest.$executeRawUnsafe(`
      INSERT INTO "${TABELA}" ("id_order_product", "id_complement", "quantidade", "preco_unitario")
      VALUES (${linhaId}, ${opcaoAId}, 2, 7)
    `);

    // segunda linha com o MESMO par: e o que a quantidade substitui
    await expect(
      prismaTest.$executeRawUnsafe(`
        INSERT INTO "${TABELA}" ("id_order_product", "id_complement", "quantidade", "preco_unitario")
        VALUES (${linhaId}, ${opcaoAId}, 1, 7)
      `)
    ).rejects.toThrow();

    // outra opcao na mesma linha continua permitida
    await prismaTest.$executeRawUnsafe(`
      INSERT INTO "${TABELA}" ("id_order_product", "id_complement", "quantidade", "preco_unitario")
      VALUES (${linhaId}, ${opcaoBId}, 1, 5)
    `);
    const linhas = await prismaTest.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT COUNT(*)::bigint AS n FROM "${TABELA}" WHERE "id_order_product" = ${linhaId}`
    );
    expect(Number(linhas[0].n)).toBe(2);
  });

  it("quantidade < 1 e preco_unitario negativo sao recusados pelo banco", async () => {
    const { linhaId, opcaoAId, opcaoBId } = await criarLinhaDePedido("checks");
    const inserir = (opcao: number, qtd: number, preco: number) =>
      prismaTest.$executeRawUnsafe(`
        INSERT INTO "${TABELA}" ("id_order_product", "id_complement", "quantidade", "preco_unitario")
        VALUES (${linhaId}, ${opcao}, ${qtd}, ${preco})
      `);

    await expect(inserir(opcaoAId, 0, 5)).rejects.toThrow(/opcao_do_pedido_quantidade_minima/);
    await expect(inserir(opcaoAId, -1, 5)).rejects.toThrow(/opcao_do_pedido_quantidade_minima/);
    await expect(inserir(opcaoAId, 1, -0.01)).rejects.toThrow(/opcao_do_pedido_preco_nao_negativo/);
    // zero e preco valido ("ja esta paga no combo")
    await expect(inserir(opcaoBId, 1, 0)).resolves.toBeDefined();
  });

  it("id_complement tem indice proprio (apagar um complemento nao faz seq scan)", async () => {
    const idx = await prismaTest.$queryRawUnsafe<{ indexname: string }[]>(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = '${TABELA}'
        AND indexname = 'Order_Product_Complement_id_complement_idx'
    `);
    expect(idx).toHaveLength(1);
  });

  it("a junção implicita antiga continua existindo durante a janela de deploy", async () => {
    // §7.2/§7.6: o backend sobe antes da loja, e num deploy rolante as
    // instancias que ainda nao reiniciaram escrevem na tabela antiga. Se
    // alguem adiantar o DROP para esta migration, este teste cai.
    const tabelas = await prismaTest.$queryRawUnsafe<{ table_name: string }[]>(`
      SELECT table_name FROM information_schema.tables
      WHERE table_name = '${TABELA_LEGADO}'
    `);
    expect(tabelas).toHaveLength(1);
  });
});

// ======================================================================
// 2) O BACKFILL, contra um schema intermediario real
// ======================================================================
//
// `foxdelivery_test` e construido por `prisma migrate deploy` sobre um banco
// VAZIO, entao o INSERT do backfill roda la contra ZERO linhas: os testes
// acima passariam com o backfill apagado. Este bloco roda o ARQUIVO real,
// com a ferramenta real, contra um banco reconstruido migration por
// migration ate o ponto EXATO anterior a esta — e semeia pedidos na forma
// ANTIGA (ids na junção implicita) antes de aplica-la.
//
// Nunca uma copia colada do SQL dentro do teste: isso so provaria que a
// copia funciona, e um edit no arquivo real nao quebraria nada.

const TEMP_DB = "foxdelivery_qtd_opcao_backfill_test";
const TEMP_DB_URL = `postgresql://foxdelivery:foxdelivery_dev@localhost:5432/${TEMP_DB}?schema=public`;

function aplicarMigrations(tempMigrationsDir: string, nomes: string[]): void {
  for (const nome of nomes) {
    const alvo = path.join(tempMigrationsDir, nome);
    if (fs.existsSync(alvo)) continue;
    copiarDiretorio(path.join(MIGRATIONS_DIR, nome), alvo);
  }
  const tempSchema = path.join(path.dirname(tempMigrationsDir), "schema.prisma");
  execSync(`npx prisma migrate deploy --schema "${tempSchema}"`, {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: TEMP_DB_URL },
    stdio: "pipe",
  });
}

describe("backfill da ligacao: pedidos antigos atravessam com quantidade e preco certos", () => {
  afterAll(async () => {
    await prismaTest.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
  });

  it(
    "quantidade 1, precoNoGrupo nulo herda o preco do produto, precoNoGrupo 0 sobrevive como 0, " +
      "e cada ligacao cai na sua linha e na sua loja",
    async () => {
      // 0. PIN: o arquivo real ainda contem exatamente o INSERT que este
      // teste esta prestes a executar via `prisma migrate deploy`. Se
      // alguem mexer no backfill, esta asercao quebra e forca uma
      // atualizacao deliberada, em vez de deixar o teste divergir em
      // silencio do que roda em producao.
      expect(lerMigracao(MIGRACAO)).toContain(
        'INSERT INTO "Order_Product_Complement" ("id_order_product", "id_complement", "quantidade", "preco_unitario")\n' +
          'SELECT j."B", j."A", 1, COALESCE(c."precoNoGrupo", p."preco")\n' +
          'FROM "_ComplementToOrder_Product" j\n' +
          'JOIN "Complement" c ON c."id" = j."A"\n' +
          'JOIN "Product" p ON p."id" = c."productId";'
      );

      // 1. Banco novo, vazio, proprio deste teste.
      await prismaTest.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
      await prismaTest.$executeRawUnsafe(`CREATE DATABASE "${TEMP_DB}"`);

      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qtd-opcao-backfill-"));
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
      const idx = todas.indexOf(MIGRACAO);
      expect(idx).toBeGreaterThan(0);

      // 2. Schema EXATO de antes desta migration.
      aplicarMigrations(tempMigrationsDir, todas.slice(0, idx));

      const temp = new PrismaClient({ datasources: { db: { url: TEMP_DB_URL } } });
      try {
        const tabelaNovaAntes = await temp.$queryRawUnsafe<{ table_name: string }[]>(
          `SELECT table_name FROM information_schema.tables WHERE table_name = '${TABELA}'`
        );
        expect(tabelaNovaAntes).toEqual([]); // o schema intermediario e mesmo o de antes

        // Os espacos de id de Complement (1..4) e Order_Product (1000..) NAO
        // podem se sobrepor. Num banco novo ambos comecam em 1, e uma mutacao
        // que troque "A" por "B" no backfill passaria calada em parte: um id
        // de Complement que por acaso tambem existe como Order_Product
        // satisfaz a FK. Com a sequence deslocada, qualquer troca vira
        // violacao de FK ou linha no lugar errado.
        await temp.$executeRawUnsafe(`ALTER SEQUENCE "Order_Product_id_seq" RESTART WITH 1000`);

        // 3. Semeia pedidos na forma ANTIGA, em SQL cru (o Client deste
        //    processo nem conhece a tabela nova, e o schema aqui e o
        //    intermediario).
        const criarLoja = async (slug: string, precoDaPizza: number) => {
          const [{ id: tenantId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Tenant" (slug, nome, main_color, "OnClose", updated_at)
            VALUES ('${slug}', '${slug}', '#000', false, NOW()) RETURNING id
          `);
          const [{ id: categoriaId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Category" ("id_tenant", nome) VALUES (${tenantId}, 'Cat') RETURNING id
          `);
          const [{ id: pizzaId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Product" ("id_tenant", "id_category", nome, preco)
            VALUES (${tenantId}, ${categoriaId}, 'Pizza', ${precoDaPizza}) RETURNING id
          `);
          const [{ id: grupoId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Complements" ("id_tenant", nome) VALUES (${tenantId}, 'Adicionais') RETURNING id
          `);
          const [{ id: fpId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "formasPagamento" ("tenantId", nome, tipo)
            VALUES (${tenantId}, 'Dinheiro', 'dinheiro') RETURNING id
          `);
          return { tenantId, categoriaId, pizzaId, grupoId, fpId };
        };

        /** Produto adicional + a opcao que o liga ao grupo. `precoNoGrupo`
         * entra como NULL, 0 ou um numero — e a distincao que o backfill
         * tem que respeitar. */
        const criarOpcao = async (
          loja: { tenantId: number; categoriaId: number; grupoId: number },
          nome: string,
          precoDoProduto: number,
          precoNoGrupo: number | null
        ) => {
          const [{ id: produtoId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Product" ("id_tenant", "id_category", nome, preco, "isComplement")
            VALUES (${loja.tenantId}, ${loja.categoriaId}, '${nome}', ${precoDoProduto}, true)
            RETURNING id
          `);
          const [{ id: opcaoId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Complement" ("complementsId", "productId", "precoNoGrupo")
            VALUES (${loja.grupoId}, ${produtoId}, ${precoNoGrupo === null ? "NULL" : precoNoGrupo})
            RETURNING id
          `);
          return opcaoId;
        };

        const criarLinha = async (
          loja: { tenantId: number; pizzaId: number; fpId: number },
          opcoes: number[]
        ) => {
          const [{ id: orderId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Order" ("id_tenant", "formaPagamentoId", troco, "shippingPrice",
                                 preco, subtotal, status, origem, tempo_estimado)
            VALUES (${loja.tenantId}, ${loja.fpId}, 0, 0, 50, 50, 'delivered', 'DELIVERY', 30)
            RETURNING id
          `);
          const [{ id: linhaId }] = await temp.$queryRawUnsafe<{ id: number }[]>(`
            INSERT INTO "Order_Product" ("id_order", "id_produto", nome_produto, preco_produto, quantidade)
            VALUES (${orderId}, ${loja.pizzaId}, 'Pizza', 50, 1) RETURNING id
          `);
          for (const opcaoId of opcoes) {
            // a forma ANTIGA: um par na junção implicita, sem quantidade
            // e sem preco. "A" = Complement, "B" = Order_Product.
            await temp.$executeRawUnsafe(
              `INSERT INTO "${TABELA_LEGADO}" ("A", "B") VALUES (${opcaoId}, ${linhaId})`
            );
          }
          return linhaId;
        };

        // Loja 1 (a que relatou o bug): pizza de 50.
        const ilma = await criarLoja("test-backfill-ilma", 50);
        // precoNoGrupo NULO => herda o preco do produto (12)
        const cremosinho = await criarOpcao(ilma, "Cremosinho", 12, null);
        // precoNoGrupo ZERO => ja paga no combo; TEM que continuar 0 mesmo
        // com o produto custando 8
        const cocaDoCombo = await criarOpcao(ilma, "Coca do combo", 8, 0);
        // precoNoGrupo explicito => manda sobre o preco do produto
        const bacon = await criarOpcao(ilma, "Bacon", 7, 3.5);

        const linhaComDuasOpcoes = await criarLinha(ilma, [cremosinho, cocaDoCombo]);
        const linhaComUma = await criarLinha(ilma, [bacon]);

        // Loja 2: existe para provar que o backfill nao cruza lojas nem
        // linhas. Preco de produto bem distinto para que um cruzamento
        // apareca no valor, e nao so na contagem.
        const outra = await criarLoja("test-backfill-outra", 99);
        const refri = await criarOpcao(outra, "Refri", 99, null);
        const linhaDaOutraLoja = await criarLinha(outra, [refri]);

        const [{ n: ligacoesAntigas }] = await temp.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT COUNT(*)::bigint AS n FROM "${TABELA_LEGADO}"`
        );
        expect(Number(ligacoesAntigas)).toBe(4);

        // 4. Aplica a migration de verdade.
        aplicarMigrations(tempMigrationsDir, [MIGRACAO]);

        const novas = await temp.$queryRawUnsafe<
          { id_order_product: number; id_complement: number; quantidade: number; preco_unitario: number }[]
        >(`
          SELECT "id_order_product", "id_complement", quantidade, preco_unitario
          FROM "${TABELA}" ORDER BY "id_order_product", "id_complement"
        `);

        // nenhuma ligacao perdida, nenhuma inventada (o guard dentro da
        // migration ja torna esta igualdade pre-condicao)
        expect(novas).toHaveLength(Number(ligacoesAntigas));

        // quantidade: UMA unidade por ligacao antiga (exato, nao aproximado:
        // o indice unico da junção antiga impedia repeticao)
        expect(novas.map((l) => l.quantidade)).toEqual([1, 1, 1, 1]);

        const deLinha = (linhaId: number) =>
          novas
            .filter((l) => l.id_order_product === linhaId)
            .map((l) => ({ opcao: l.id_complement, preco: l.preco_unitario }))
            .sort((a, b) => a.opcao - b.opcao);

        expect(deLinha(linhaComDuasOpcoes)).toEqual(
          [
            { opcao: cremosinho, preco: 12 }, // nulo herdou o preco do produto
            { opcao: cocaDoCombo, preco: 0 }, // ZERO sobreviveu como zero
          ].sort((a, b) => a.opcao - b.opcao)
        );
        expect(deLinha(linhaComUma)).toEqual([{ opcao: bacon, preco: 3.5 }]);
        // escopo: a linha da outra loja recebeu a opcao DELA, ao preco DELA
        expect(deLinha(linhaDaOutraLoja)).toEqual([{ opcao: refri, preco: 99 }]);
      } finally {
        await temp.$disconnect();
      }
    },
    180000
  );
});
