import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import { definirPrecoDaOpcao } from "./complementController";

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

const SLUG = "test-preco-opcao";

/** Combo com uma lata de Coca que, avulsa, custa R$ 8,00. */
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
    data: { id_tenant: tenant.id, nome: "Bebidas" },
  });
  const lata = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Coca lata", preco: 8 },
  });
  const grupo = await prismaTest.complements.create({
    data: { id_tenant: tenant.id, nome: "Refrigerante do combo" },
  });
  const opcao = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: lata.id },
  });

  return { tenant, lata, grupo, opcao };
}

const req = (p: { params?: any; body?: any } = {}) =>
  ({
    params: { tenantSlug: SLUG, ...(p.params ?? {}) },
    body: p.body ?? {},
  }) as any;

async function definir(grupoId: number, produtoId: number, precoNoGrupo: unknown) {
  const res = mockRes();
  await definirPrecoDaOpcao(
    req({
      params: { complementsId: String(grupoId), productId: String(produtoId) },
      body: { precoNoGrupo },
    }),
    res,
  );
  return res;
}

describe("preço da opção dentro do grupo", () => {
  beforeEach(async () => {
    await cenario();
  });

  it("começa herdando o preço do produto", async () => {
    const { opcao } = await cenario();
    const gravado = await prismaTest.complement.findUniqueOrThrow({
      where: { id: opcao.id },
    });
    expect(gravado.precoNoGrupo).toBeNull();
  });

  /** O caso que motivou tudo: a lata vale R$ 8,00 avulsa e R$ 0,00 no combo. */
  it("zera a opção sem mexer no preço do produto", async () => {
    const { grupo, lata } = await cenario();

    const res = await definir(grupo.id, lata.id, "0");
    expect(res.statusCode).toBe(200);
    expect(res.body.precoNoGrupo).toBe(0);
    expect(res.body.precoEfetivo).toBe(0);
    expect(res.body.herdado).toBe(false);

    // O produto continua custando R$ 8,00 na aba dele.
    const produto = await prismaTest.product.findUniqueOrThrow({ where: { id: lata.id } });
    expect(produto.preco).toBe(8);
  });

  it("aceita um preço diferente do produto", async () => {
    const { grupo, lata } = await cenario();
    const res = await definir(grupo.id, lata.id, "2,50");
    expect(res.body.precoNoGrupo).toBe(2.5);
    expect(res.body.precoEfetivo).toBe(2.5);
  });

  /**
   * Zero e vazio pedem coisas opostas, e a rota precisa distinguir: zero é
   * "aqui não se cobra", vazio é "volte a seguir o produto".
   */
  it("vazio volta a herdar; zero não", async () => {
    const { grupo, lata } = await cenario();

    await definir(grupo.id, lata.id, "0");
    expect(
      (await prismaTest.complement.findFirstOrThrow({ where: { productId: lata.id } }))
        .precoNoGrupo,
    ).toBe(0);

    const limpo = await definir(grupo.id, lata.id, "");
    expect(limpo.body.precoNoGrupo).toBeNull();
    expect(limpo.body.herdado).toBe(true);
    expect(limpo.body.precoEfetivo).toBe(8);
  });

  it("herdado acompanha o reajuste do produto", async () => {
    const { grupo, lata } = await cenario();
    await prismaTest.product.update({ where: { id: lata.id }, data: { preco: 9.5 } });

    const res = await definir(grupo.id, lata.id, null);
    expect(res.body.precoEfetivo).toBe(9.5);
  });

  /** Zero é uma DECISÃO: não muda quando o produto encarece. */
  it("zerado não acompanha o reajuste", async () => {
    const { grupo, lata } = await cenario();
    await definir(grupo.id, lata.id, "0");
    await prismaTest.product.update({ where: { id: lata.id }, data: { preco: 99 } });

    const opcao = await prismaTest.complement.findFirstOrThrow({
      where: { productId: lata.id },
      include: { product: true },
    });
    expect(opcao.precoNoGrupo).toBe(0);
  });

  it("recusa preço negativo e texto", async () => {
    const { grupo, lata } = await cenario();
    for (const v of ["-1", "abc", "1.234"]) {
      const res = await definir(grupo.id, lata.id, v);
      expect(res.statusCode, `valor ${v}`).toBe(400);
    }
  });

  /** O banco é a última linha: o CHECK existe mesmo se a rota mudar. */
  it("o banco recusa preço negativo", async () => {
    const { opcao } = await cenario();
    await expect(
      prismaTest.complement.update({
        where: { id: opcao.id },
        data: { precoNoGrupo: -5 },
      }),
    ).rejects.toThrow();
  });

  it("opção que não está no grupo responde 404", async () => {
    const { grupo } = await cenario();
    const res = await definir(grupo.id, 999999, "0");
    expect(res.statusCode).toBe(404);
  });

  /**
   * O tenant é checado pelo GRUPO: sem isso, qualquer usuário autenticado
   * mexeria no preço do combo de outra loja.
   */
  it("não deixa mexer no grupo de outra loja", async () => {
    const outra = await prismaTest.tenant.upsert({
      where: { slug: "test-preco-outra" },
      update: {},
      create: { slug: "test-preco-outra", nome: "O", main_color: "#000", OnClose: false },
    });
    await prismaTest.complement.deleteMany({
      where: { complements: { id_tenant: outra.id } },
    });
    await prismaTest.complements.deleteMany({ where: { id_tenant: outra.id } });
    await prismaTest.product.deleteMany({ where: { id_tenant: outra.id } });
    await prismaTest.category.deleteMany({ where: { id_tenant: outra.id } });

    const cat = await prismaTest.category.create({
      data: { id_tenant: outra.id, nome: "X" },
    });
    const p = await prismaTest.product.create({
      data: { id_tenant: outra.id, id_category: cat.id, nome: "Alheio", preco: 5 },
    });
    const g = await prismaTest.complements.create({
      data: { id_tenant: outra.id, nome: "Grupo alheio" },
    });
    const o = await prismaTest.complement.create({
      data: { complementsId: g.id, productId: p.id },
    });

    // A requisição vai com o slug da PRIMEIRA loja.
    const res = await definir(g.id, p.id, "0");
    expect(res.statusCode).toBe(404);

    const intacto = await prismaTest.complement.findUniqueOrThrow({ where: { id: o.id } });
    expect(intacto.precoNoGrupo).toBeNull();
  });
});
