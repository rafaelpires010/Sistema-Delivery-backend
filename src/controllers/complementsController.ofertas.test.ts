import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import { definirProdutosDoGrupo } from "./complementsController";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    res.body = body;
    return res;
  };
  res.send = () => res;
  return res;
}

const SLUG = "test-ofertas-grupo";

/** Três lanches, uma opção (bacon) e um grupo de molhos. */
async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });

  await prismaTest.complement.deleteMany({
    where: { complements: { id_tenant: tenant.id } },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: tenant.id } });

  const categoria = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Lanches" },
  });
  const produto = (nome: string, isComplement = false) =>
    prismaTest.product.create({
      data: {
        id_tenant: tenant.id,
        id_category: categoria.id,
        nome,
        preco: 30,
        isComplement,
      },
    });

  const a = await produto("Clássico");
  const b = await produto("Cheddar");
  const c = await produto("Frango");
  const bacon = await produto("Bacon extra", true);

  const grupo = await prismaTest.complements.create({
    data: { id_tenant: tenant.id, nome: "Escolha seu molho" },
  });

  return { tenant, grupo, a, b, c, bacon };
}

const req = (groupId: number, productIds: unknown, slug = SLUG) =>
  ({
    params: { tenantSlug: slug, groupId: String(groupId) },
    body: { productIds },
  }) as any;

async function definir(groupId: number, productIds: unknown, slug = SLUG) {
  const res = mockRes();
  await definirProdutosDoGrupo(req(groupId, productIds, slug), res);
  return res;
}

const ofertas = (grupoId: number) =>
  prismaTest.complements
    .findUniqueOrThrow({
      where: { id: grupoId },
      include: { products: { select: { nome: true }, orderBy: { nome: "asc" } } },
    })
    .then((g) => g.products.map((p) => p.nome));

describe("produtos que oferecem um grupo", () => {
  beforeEach(async () => {
    await cenario();
  });

  /** O ponto da rota: doze lanches num clique, em vez de doze edições. */
  it("vincula vários produtos de uma vez", async () => {
    const { grupo, a, b, c } = await cenario();

    const res = await definir(grupo.id, [a.id, b.id, c.id]);
    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(3);
    expect(await ofertas(grupo.id)).toEqual(["Cheddar", "Clássico", "Frango"]);
  });

  /**
   * SUBSTITUI a lista, não acrescenta: é o que casa com um diálogo de caixas
   * marcadas, onde salvar significa "é isto".
   */
  it("salvar de novo substitui a lista inteira", async () => {
    const { grupo, a, b, c } = await cenario();
    await definir(grupo.id, [a.id, b.id, c.id]);

    await definir(grupo.id, [b.id]);
    expect(await ofertas(grupo.id)).toEqual(["Cheddar"]);
  });

  it("lista vazia desvincula de todos", async () => {
    const { grupo, a, b } = await cenario();
    await definir(grupo.id, [a.id, b.id]);

    const res = await definir(grupo.id, []);
    expect(res.statusCode).toBe(200);
    expect(await ofertas(grupo.id)).toEqual([]);
  });

  it("ids repetidos contam uma vez", async () => {
    const { grupo, a } = await cenario();
    const res = await definir(grupo.id, [a.id, a.id, a.id]);
    expect(res.body.total).toBe(1);
    expect(await ofertas(grupo.id)).toEqual(["Clássico"]);
  });

  /**
   * A mesma regra do lado do produto. Sem repeti-la aqui, a tela de grupos
   * seria um caminho lateral para criar o estado que o outro lado proíbe.
   */
  it("recusa produto que é opção", async () => {
    const { grupo, a, bacon } = await cenario();
    const res = await definir(grupo.id, [a.id, bacon.id]);

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("Bacon extra");
    // E NADA foi gravado: a recusa é da chamada inteira.
    expect(await ofertas(grupo.id)).toEqual([]);
  });

  /**
   * Descartar o id inválido em silêncio faria a tela mostrar três vinculados
   * e o banco guardar dois.
   */
  it("id inexistente recusa a chamada inteira", async () => {
    const { grupo, a, b } = await cenario();
    const res = await definir(grupo.id, [a.id, b.id, 999999]);

    expect(res.statusCode).toBe(404);
    expect(await ofertas(grupo.id)).toEqual([]);
  });

  it("recusa lista malformada", async () => {
    const { grupo } = await cenario();
    for (const corpo of ["x", 7, null, undefined]) {
      expect((await definir(grupo.id, corpo)).statusCode, String(corpo)).toBe(400);
    }
    for (const lista of [["abc"], [0], [-3], [1.5]]) {
      expect((await definir(grupo.id, lista)).statusCode, JSON.stringify(lista)).toBe(400);
    }
  });

  it("grupo de outra loja responde 404", async () => {
    const outra = await prismaTest.tenant.upsert({
      where: { slug: "test-ofertas-outra" },
      update: {},
      create: {
        slug: "test-ofertas-outra",
        nome: "O",
        main_color: "#000",
        OnClose: false,
      },
    });
    await prismaTest.complements.deleteMany({ where: { id_tenant: outra.id } });
    const alheio = await prismaTest.complements.create({
      data: { id_tenant: outra.id, nome: "Grupo alheio" },
    });

    const { a } = await cenario();
    // A requisição vai com o slug da PRIMEIRA loja.
    const res = await definir(alheio.id, [a.id]);
    expect(res.statusCode).toBe(404);
    expect(await ofertas(alheio.id)).toEqual([]);
  });

  it("produto de outra loja responde 404", async () => {
    const { grupo } = await cenario();
    const outra = await prismaTest.tenant.findUniqueOrThrow({
      where: { slug: "test-ofertas-outra" },
    });
    await prismaTest.product.deleteMany({ where: { id_tenant: outra.id } });
    await prismaTest.category.deleteMany({ where: { id_tenant: outra.id } });
    const cat = await prismaTest.category.create({
      data: { id_tenant: outra.id, nome: "X" },
    });
    const alheio = await prismaTest.product.create({
      data: { id_tenant: outra.id, id_category: cat.id, nome: "De outra loja", preco: 1 },
    });

    const res = await definir(grupo.id, [alheio.id]);
    expect(res.statusCode).toBe(404);
    expect(await ofertas(grupo.id)).toEqual([]);
  });
});
