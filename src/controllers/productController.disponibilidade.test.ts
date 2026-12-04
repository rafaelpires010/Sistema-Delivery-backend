import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import { getProductById } from "./productController";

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
  res.send = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

const SLUG = "test-produto-disponibilidade";

/** Recria o tenant do zero com a politica de estoque pedida. */
async function cenario(fecha: boolean) {
  const t = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: { estoqueFechaCardapio: fecha },
    create: {
      slug: SLUG,
      nome: "T",
      main_color: "#000",
      OnClose: false,
      estoqueFechaCardapio: fecha,
    },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: t.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: t.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: t.id } });

  const cat = await prismaTest.category.create({
    data: { id_tenant: t.id, nome: "Cat" },
  });
  const novoProduto = (nome: string, extra: object = {}) =>
    prismaTest.product.create({
      data: { id_tenant: t.id, id_category: cat.id, nome, preco: 10, ...extra },
    });

  const principal = await novoProduto("Principal");
  return { t, principal, novoProduto };
}

/** Liga `principal` a um grupo com uma opcao apontando para `opcao`. */
async function grupoCom(
  t: { id: number },
  principalId: number,
  opcaoId: number,
  grupoAtivo = true
) {
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: t.id,
      nome: "Grupo",
      ativo: grupoAtivo,
      products: { connect: { id: principalId } },
    },
  });
  await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: opcaoId },
  });
  return grupo;
}

async function buscar(productId: number) {
  const res = mockRes();
  await getProductById(
    { params: { tenantSlug: SLUG, productId: String(productId) } } as any,
    res,
    (() => {}) as any
  );
  return res;
}

describe("getProductById só oferece o que está no ar", () => {
  beforeEach(async () => {
    await cenario(true);
  });

  it("omite grupo inativo", async () => {
    const { t, principal, novoProduto } = await cenario(true);
    const opcao = await novoProduto("Opcao");
    await grupoCom(t, principal.id, opcao.id, false);

    const res = await buscar(principal.id);
    expect(res.statusCode).toBe(200);
    expect(res.body.complements).toHaveLength(0);
  });

  it("omite opcao cujo produto esta inativo", async () => {
    const { t, principal, novoProduto } = await cenario(true);
    const opcao = await novoProduto("Opcao", { ativo: false });
    await grupoCom(t, principal.id, opcao.id);

    const res = await buscar(principal.id);
    expect(res.body.complements).toHaveLength(1);
    expect(res.body.complements[0].items).toHaveLength(0);
  });

  it("com estoqueFechaCardapio=true, omite opcao sem estoque", async () => {
    const { t, principal, novoProduto } = await cenario(true);
    const opcao = await novoProduto("Opcao", { disponivel: false });
    await grupoCom(t, principal.id, opcao.id);

    const res = await buscar(principal.id);
    expect(res.body.complements[0].items).toHaveLength(0);
  });

  /** A politica e do lojista: quem trata estoque como custo nao perde venda. */
  it("com estoqueFechaCardapio=false, mantem a opcao sem estoque", async () => {
    const { t, principal, novoProduto } = await cenario(false);
    const opcao = await novoProduto("Opcao", { disponivel: false });
    await grupoCom(t, principal.id, opcao.id);

    const res = await buscar(principal.id);
    expect(res.body.complements[0].items).toHaveLength(1);
    expect(res.body.complements[0].items[0].productId).toBe(opcao.id);
  });

  it("mantem grupo e opcao normais", async () => {
    const { t, principal, novoProduto } = await cenario(true);
    const opcao = await novoProduto("Opcao");
    await grupoCom(t, principal.id, opcao.id);

    const res = await buscar(principal.id);
    expect(res.body.complements).toHaveLength(1);
    expect(res.body.complements[0].items).toHaveLength(1);
  });

  /**
   * O produto da outra loja nao vaza pelo slug desta.
   *
   * O `id` do produto e global e vem da URL: sem o `id_tenant` no `where`,
   * trocar so o numero na barra de enderecos entregaria o cardapio inteiro
   * do vizinho — nome, preco e os grupos que ele oferece.
   */
  it("produto de outra loja responde 404", async () => {
    await cenario(true);
    const outra = await prismaTest.tenant.upsert({
      where: { slug: "test-produto-outra-loja" },
      update: {},
      create: {
        slug: "test-produto-outra-loja",
        nome: "O",
        main_color: "#000",
        OnClose: false,
      },
    });
    await prismaTest.product.deleteMany({ where: { id_tenant: outra.id } });
    await prismaTest.category.deleteMany({ where: { id_tenant: outra.id } });
    const cat = await prismaTest.category.create({
      data: { id_tenant: outra.id, nome: "Cat" },
    });
    const alheio = await prismaTest.product.create({
      data: { id_tenant: outra.id, id_category: cat.id, nome: "Da outra loja", preco: 10 },
    });

    // A requisicao vai com o slug da PRIMEIRA loja.
    const res = await buscar(alheio.id);
    expect(res.statusCode).toBe(404);
    expect(res.body?.nome).toBeUndefined();
  });

  it("tenant inexistente continua 404", async () => {
    const res = mockRes();
    await getProductById(
      { params: { tenantSlug: "nao-existe-xyz", productId: "1" } } as any,
      res,
      (() => {}) as any
    );
    expect(res.statusCode).toBe(404);
  });
});
