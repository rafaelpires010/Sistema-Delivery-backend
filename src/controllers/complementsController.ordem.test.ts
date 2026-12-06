import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import { getAllComplementsGroups } from "./complementsController";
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
    const { grupos } = await cenario([0, 0, 0]);
    // Um UPDATE muda a posicao fisica da linha no heap: e o que fazia a ordem
    // sem `orderBy` mudar sozinha.
    await prismaTest.complements.update({
      where: { id: grupos[0].id },
      data: { nome: "G0 editado" },
    });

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
