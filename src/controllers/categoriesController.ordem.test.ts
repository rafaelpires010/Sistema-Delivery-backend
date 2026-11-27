import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import {
  getCategoriesByTenant,
  reordenarCategorias,
} from "./categoriesController";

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
  return res;
}

const SLUG = "test-ordem-cat";

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: tenant.id } });

  const criadas = [];
  for (const [i, nome] of ["Lanches", "Bebidas", "Sobremesas"].entries()) {
    criadas.push(
      await prismaTest.category.create({
        data: { id_tenant: tenant.id, nome, ordem: i + 1 },
      })
    );
  }
  return { tenant, criadas };
}

const req = (body: any = {}) => ({ params: { tenantSlug: SLUG }, body }) as any;

describe("ordem das categorias", () => {
  beforeEach(async () => {
    await cenario();
  });

  /**
   * Sem `orderBy`, a ordem vinha do plano do Postgres e mudava apos qualquer
   * UPDATE — o cardapio do cliente se reorganizava sozinho.
   */
  it("a listagem respeita a ordem gravada", async () => {
    const { criadas } = await cenario();
    await prismaTest.category.update({
      where: { id: criadas[2].id },
      data: { ordem: 0 },
    });

    const res = mockRes();
    await getCategoriesByTenant(req(), res);
    expect(res.body.map((c: any) => c.nome)).toEqual([
      "Sobremesas",
      "Lanches",
      "Bebidas",
    ]);
  });

  it("reordena na sequencia recebida e devolve a lista nova", async () => {
    const { criadas } = await cenario();
    const [lanches, bebidas, sobremesas] = criadas;

    const res = mockRes();
    await reordenarCategorias(req({ ids: [bebidas.id, sobremesas.id, lanches.id] }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.map((c: any) => c.nome)).toEqual([
      "Bebidas",
      "Sobremesas",
      "Lanches",
    ]);
    const gravadas = await prismaTest.category.findMany({
      where: { id: { in: criadas.map((c) => c.id) } },
      orderBy: { ordem: "asc" },
    });
    expect(gravadas.map((c) => c.ordem)).toEqual([1, 2, 3]);
  });

  /**
   * Subconjunto deixaria as de fora com a ordem antiga, colidindo com as
   * novas posicoes — o cardapio sairia numa ordem que ninguem pediu.
   */
  it("recusa lista que nao cobre todas as categorias", async () => {
    const { criadas } = await cenario();
    const res = mockRes();
    await reordenarCategorias(req({ ids: [criadas[0].id, criadas[1].id] }), res);
    expect(res.statusCode).toBe(409);
  });

  it("recusa categoria de outra loja", async () => {
    await cenario();
    const outro = await prismaTest.tenant.upsert({
      where: { slug: `${SLUG}-outro` },
      update: {},
      create: { slug: `${SLUG}-outro`, nome: "O", main_color: "#000", OnClose: false },
    });
    const alheia = await prismaTest.category.create({
      data: { id_tenant: outro.id, nome: "Alheia" },
    });

    const res = mockRes();
    await reordenarCategorias(req({ ids: [alheia.id] }), res);
    expect(res.statusCode).toBe(400);
  });

  it("recusa ids repetidos", async () => {
    const { criadas } = await cenario();
    const res = mockRes();
    await reordenarCategorias(
      req({ ids: [criadas[0].id, criadas[0].id, criadas[1].id] }),
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it("recusa lista vazia ou ausente", async () => {
    const vazia = mockRes();
    await reordenarCategorias(req({ ids: [] }), vazia);
    expect(vazia.statusCode).toBe(400);

    const ausente = mockRes();
    await reordenarCategorias(req({}), ausente);
    expect(ausente.statusCode).toBe(400);
  });

  /** Nenhuma posicao pode ficar gravada se a chamada foi recusada. */
  it("recusa nao altera nada", async () => {
    const { criadas } = await cenario();
    await reordenarCategorias(req({ ids: [criadas[0].id] }), mockRes());

    const depois = await prismaTest.category.findMany({
      where: { id: { in: criadas.map((c) => c.id) } },
      orderBy: { ordem: "asc" },
    });
    expect(depois.map((c) => c.nome)).toEqual(["Lanches", "Bebidas", "Sobremesas"]);
  });
});
