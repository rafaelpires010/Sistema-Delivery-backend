import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import {
  createComplementsGroup,
  getAllComplementsGroups,
  reordenarGrupos,
} from "./complementsController";
import adminRouter from "../routes/painel-delivery/admin";
import { verifyJWT } from "../middlewares/jwt";
import { exigirMembroDoTenant } from "../middlewares/tenantMembership";
import { getProductById, getProductsByTenantActive } from "./productController";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  res.send = res.json;
  return res;
}

const SLUG = "test-ordem-grupos";

/**
 * Cria os grupos NA ORDEM DE `ordens` (ids crescentes na mesma sequencia) e
 * liga todos a um unico produto, para exercitar tambem as rotas de produto.
 */
async function cenario(ordens: number[]) {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.complements.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: tenant.id } });

  const categoria = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Lanches" },
  });

  const grupos = [];
  for (const [i, ordem] of ordens.entries()) {
    grupos.push(
      await prismaTest.complements.create({
        data: { id_tenant: tenant.id, nome: `G${i}`, ordem },
      }),
    );
  }
  const produto = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "X-Burger",
      preco: 20,
      complements: { connect: grupos.map((g) => ({ id: g.id })) },
    },
  });
  return { grupos, produto };
}

const reqLoja = (extra: any = {}) =>
  ({ params: { tenantSlug: SLUG, ...extra } }) as any;

/**
 * Quatro grupos empatados em ordem 0, com os DOIS primeiros atualizados.
 *
 * Esta forma exata nao e capricho — e o que torna o teste capaz de falhar.
 * Um UPDATE reescreve a linha no fim da tabela, entao atualizar G0 e G1 deixa
 * a ordem fisica em G2, G3, G0, G1 enquanto a ordem de id segue G0..G3. Medido
 * neste banco: sem o desempate a consulta devolve `12,13,10,11`; com ele,
 * `10,11,12,13`.
 *
 * A versao anterior destes dois testes usava tres grupos e UM update, e o
 * Postgres devolvia a ordem de id de qualquer jeito — tirar `{ id: "asc" }`
 * nao quebrava nada, e os testes "do desempate" na verdade nao o fixavam.
 * Descoberto rodando a mutacao, nao lendo o codigo.
 */
async function embaralhaOHeap() {
  const criado = await cenario([0, 0, 0, 0]);
  for (const g of criado.grupos.slice(0, 2)) {
    await prismaTest.complements.update({
      where: { id: g.id },
      data: { nome: `${g.nome} editado` },
    });
  }
  return criado;
}

describe("ordem dos grupos de complementos", () => {
  beforeEach(async () => {
    await cenario([0]);
  });

  it("lista os grupos por ordem, desempatando por id", async () => {
    // criados fora de ordem: ordem 2, 1, 0
    const { grupos } = await cenario([2, 1, 0]);

    const res = mockRes();
    await getAllComplementsGroups(reqLoja(), res);
    expect(res.body.map((g: any) => g.id)).toEqual([
      grupos[2].id,
      grupos[1].id,
      grupos[0].id,
    ]);
  });

  /**
   * O default 0 deixa todo grupo existente empatado; o desempate por `id`
   * tem de reproduzir exatamente a ordem de hoje (criacao), senao a migration
   * mexeria no cardapio de lojas que nunca arrastaram nada.
   */
  it("grupos empatados em ordem saem por id crescente", async () => {
    const { grupos } = await embaralhaOHeap();

    const res = mockRes();
    await getAllComplementsGroups(reqLoja(), res);
    expect(res.body.map((g: any) => g.id)).toEqual(grupos.map((g) => g.id));
  });

  it("o default da coluna e zero", async () => {
    const tenant = await prismaTest.tenant.findUniqueOrThrow({
      where: { slug: SLUG },
    });
    const g = await prismaTest.complements.create({
      data: { id_tenant: tenant.id, nome: "sem ordem" },
    });
    expect(g.ordem).toBe(0);
  });

  it("a pagina do produto devolve os grupos na ordem do lojista", async () => {
    const { grupos, produto } = await cenario([2, 1, 0]);

    const res = mockRes();
    await getProductById(reqLoja({ productId: String(produto.id) }), res);
    const body = res.body.product ?? res.body;
    expect(body.complements.map((g: any) => g.id)).toEqual([
      grupos[2].id,
      grupos[1].id,
      grupos[0].id,
    ]);
  });

  /**
   * O desempate importa MAIS aqui do que na lista do painel: hoje toda loja
   * viva tem os grupos empatados em ordem 0, e a promessa de que ninguem ve
   * diferenca ate arrastar algo se apoia inteira neste `{ id: "asc" }`. Sem
   * ele, a pagina do produto da Ilma's passaria a sair na ordem que o Postgres
   * escolher — exatamente o que a coluna veio evitar.
   */
  it("na pagina do produto, grupos empatados saem por id crescente", async () => {
    const { grupos, produto } = await embaralhaOHeap();

    const res = mockRes();
    await getProductById(reqLoja({ productId: String(produto.id) }), res);
    const body = res.body.product ?? res.body;
    expect(body.complements.map((g: any) => g.id)).toEqual(
      grupos.map((g) => g.id),
    );
  });

  it("a lista de produtos da vitrine devolve os grupos na ordem do lojista", async () => {
    const { grupos } = await cenario([2, 1, 0]);

    const res = mockRes();
    await getProductsByTenantActive(reqLoja(), res);
    const lista = Array.isArray(res.body) ? res.body : res.body.products;
    expect(lista[0].complements.map((g: any) => g.id)).toEqual([
      grupos[2].id,
      grupos[1].id,
      grupos[0].id,
    ]);
  });
});


describe("PUT /groups/reordenar", () => {
  const SLUG_B = "test-ordem-grupos-b";

  const chamar = async (ids: unknown) => {
    const res = mockRes();
    await reordenarGrupos({ params: { tenantSlug: SLUG }, body: { ids } } as any, res);
    return res;
  };
  const ordensNoBanco = async () => {
    const t = await prismaTest.tenant.findUniqueOrThrow({ where: { slug: SLUG } });
    const gs = await prismaTest.complements.findMany({
      where: { id_tenant: t.id },
      orderBy: { id: "asc" },
    });
    return gs.map((g) => g.ordem);
  };

  it("grava a ordem na sequencia recebida", async () => {
    const { grupos } = await cenario([0, 0, 0]);
    const [a, b, c] = grupos.map((g) => g.id);

    const res = await chamar([c, a, b]);
    expect(res.statusCode).toBe(200);
    expect(res.body.map((g: any) => g.id)).toEqual([c, a, b]);
    expect(res.body.map((g: any) => g.ordem)).toEqual([1, 2, 3]);

    // e a listagem passa a refletir a nova ordem
    const lista = mockRes();
    await getAllComplementsGroups(reqLoja(), lista);
    expect(lista.body.map((g: any) => g.id)).toEqual([c, a, b]);
  });

  it("recusa lista vazia ou nao-array", async () => {
    await cenario([0, 0]);
    expect((await chamar([])).statusCode).toBe(400);
    expect((await chamar(undefined)).statusCode).toBe(400);
    expect((await chamar("1,2")).statusCode).toBe(400);
    expect((await chamar(["a", "b"])).statusCode).toBe(400);
    expect(await ordensNoBanco()).toEqual([0, 0]);
  });

  it("recusa ids repetidos", async () => {
    const { grupos } = await cenario([0, 0]);
    const a = grupos[0].id;
    const res = await chamar([a, a]);
    expect(res.statusCode).toBe(400);
    expect(await ordensNoBanco()).toEqual([0, 0]);
  });

  it("recusa id de grupo de OUTRA loja", async () => {
    const { grupos } = await cenario([0, 0]);
    const outra = await prismaTest.tenant.upsert({
      where: { slug: SLUG_B },
      update: {},
      create: { slug: SLUG_B, nome: "B", main_color: "#000", OnClose: false },
    });
    await prismaTest.complements.deleteMany({ where: { id_tenant: outra.id } });
    const alheio = await prismaTest.complements.create({
      data: { id_tenant: outra.id, nome: "alheio", ordem: 7 },
    });

    // mesmo tamanho da lista da loja, para que so a posse separe 400 de 200
    const res = await chamar([grupos[0].id, alheio.id]);
    expect(res.statusCode).toBe(400);
    expect(await ordensNoBanco()).toEqual([0, 0]);
    const intacto = await prismaTest.complements.findUniqueOrThrow({
      where: { id: alheio.id },
    });
    expect(intacto.ordem).toBe(7);
  });

  it("recusa lista que nao cobre todos os grupos", async () => {
    const { grupos } = await cenario([5, 6, 7]);
    const res = await chamar([grupos[2].id, grupos[0].id]);
    expect(res.statusCode).toBe(409);
    expect(await ordensNoBanco()).toEqual([5, 6, 7]);
  });

  it("nao grava nada se a transacao falhar no meio", async () => {
    const { grupos } = await cenario([9, 8, 7]);
    // O terceiro update (ordem 3) explode; os dois primeiros ja rodaram.
    await prismaTest.complements.update({
      where: { id: grupos[0].id },
      data: { nome: "FALHA" },
    });
    await prismaTest.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION test_falha_reordem() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'falha de teste'; END; $$ LANGUAGE plpgsql`,
    );
    await prismaTest.$executeRawUnsafe(
      `CREATE TRIGGER test_falha_reordem BEFORE UPDATE ON "Complements"
       FOR EACH ROW WHEN (NEW.nome = 'FALHA' AND NEW.ordem = 3)
       EXECUTE FUNCTION test_falha_reordem()`,
    );
    try {
      const res = await chamar([grupos[1].id, grupos[2].id, grupos[0].id]);
      expect(res.statusCode).toBe(500);
      expect(await ordensNoBanco()).toEqual([9, 8, 7]);
    } finally {
      await prismaTest.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS test_falha_reordem ON "Complements"`,
      );
      await prismaTest.$executeRawUnsafe(
        `DROP FUNCTION IF EXISTS test_falha_reordem()`,
      );
    }
  });

  /**
   * Le a tabela de rotas REAL. O verifyJWT e conferido por posicao (ele
   * precisa de token) e pulado; o resto da cadeia executa de verdade.
   */
  const rotasPut = () =>
    (adminRouter as any).stack
      .filter((c: any) => c.route && c.route.methods.put)
      .map((c: any) => ({
        caminho: c.route.path as string,
        handlers: c.route.stack.map((h: any) => h.handle),
      }));

  it("lojista de outra loja nao reordena os grupos daqui", async () => {
    const { grupos } = await cenario([4, 5]);
    const rota = rotasPut().find(
      (r: any) => r.caminho === "/:tenantSlug/groups/reordenar",
    );
    expect(rota, "rota nao registrada").toBeDefined();
    expect(rota.handlers[0]).toBe(verifyJWT);
    expect(rota.handlers[1]).toBe(exigirMembroDoTenant);

    const outra = await prismaTest.tenant.upsert({
      where: { slug: SLUG_B },
      update: {},
      create: { slug: SLUG_B, nome: "B", main_color: "#000", OnClose: false },
    });
    const email = "ordem-grupos-forasteiro@test.com";
    const forasteiro = await prismaTest.user.upsert({
      where: { email },
      update: {},
      create: { nome: "F", telefone: "0", email, senha: "x" },
    });
    await prismaTest.userTenant.upsert({
      where: { userId_tenantId: { userId: forasteiro.id, tenantId: outra.id } },
      update: {},
      create: { userId: forasteiro.id, tenantId: outra.id },
    });

    const req: any = {
      params: { tenantSlug: SLUG },
      body: { ids: [grupos[1].id, grupos[0].id] },
      user: forasteiro,
    };
    const res = mockRes();
    for (const h of rota.handlers.slice(1)) {
      let seguiu = false;
      await h(req, res, () => {
        seguiu = true;
      });
      if (!seguiu) break;
    }

    expect(res.statusCode).toBe(403);
    expect(await ordensNoBanco()).toEqual([4, 5]);
  });

  it("a rota esta registrada antes de /groups/:groupId", () => {
    const caminhos = rotasPut().map((r: any) => r.caminho);
    const i = caminhos.indexOf("/:tenantSlug/groups/reordenar");
    const j = caminhos.indexOf("/:tenantSlug/groups/:groupId");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThan(i);
  });
});

describe("POST /groups: grupo novo nasce no fim", () => {
  const criar = async (nome: string) => {
    const res = mockRes();
    await createComplementsGroup(
      { params: { tenantSlug: SLUG }, body: { nome } } as any,
      res,
    );
    return res;
  };

  it("com grupos em 1, 2, 3 o novo recebe ordem 4", async () => {
    await cenario([1, 2, 3]);
    const res = await criar("Bacon extra");
    expect(res.statusCode).toBe(201);
    expect(res.body.ordem).toBe(4);
  });

  it("sem nenhum grupo o primeiro recebe ordem 1", async () => {
    await cenario([]);
    const res = await criar("Ponto da carne");
    expect(res.statusCode).toBe(201);
    expect(res.body.ordem).toBe(1);
  });

  it("o grupo novo aparece por ultimo na listagem", async () => {
    const { grupos } = await cenario([1, 2, 3]);
    const res = await criar("Bacon extra");

    const lista = mockRes();
    await getAllComplementsGroups(reqLoja(), lista);
    expect(lista.body.map((g: any) => g.id)).toEqual([
      ...grupos.map((g) => g.id),
      res.body.id,
    ]);
  });

  it("a ordem considera so os grupos da propria loja", async () => {
    await cenario([1, 2]);
    const outra = await prismaTest.tenant.upsert({
      where: { slug: "test-ordem-grupos-b" },
      update: {},
      create: { slug: "test-ordem-grupos-b", nome: "B", main_color: "#000", OnClose: false },
    });
    await prismaTest.complements.deleteMany({ where: { id_tenant: outra.id } });
    await prismaTest.complements.create({
      data: { id_tenant: outra.id, nome: "alheio", ordem: 50 },
    });
    const res = await criar("novo");
    expect(res.body.ordem).toBe(3);
  });
});
