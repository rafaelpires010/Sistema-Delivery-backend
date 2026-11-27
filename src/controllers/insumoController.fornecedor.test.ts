import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import {
  listarInsumos,
  criarInsumo,
  atualizarInsumo,
} from "./insumoController";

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

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

async function montarFornecedor(tenantId: number, nome: string) {
  return prismaTest.fornecedor.create({
    data: {
      tenantId,
      nome,
      pessoaContato: "C",
      email: "c@c.com",
      telefone: "1",
      tipo: "Distribuidor",
    },
  });
}

describe("insumo — fornecedor padrao", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("criarInsumo aceita fornecedorPadraoId e listarInsumos o devolve", async () => {
    const tenant = await montarTenant("test-insf-t1");
    const fornecedor = await montarFornecedor(tenant.id, "Alfa");

    const resCriar = mockRes();
    await criarInsumo(
      {
        params: { tenantSlug: tenant.slug },
        body: {
          nome: "Queijo",
          unidadeBase: "g",
          fornecedorPadraoId: fornecedor.id,
        },
      } as any,
      resCriar
    );
    expect(resCriar.statusCode).toBe(201);

    const resListar = mockRes();
    await listarInsumos({ params: { tenantSlug: tenant.slug } } as any, resListar);
    expect(resListar.body).toHaveLength(1);
    expect(resListar.body[0].fornecedorPadraoId).toBe(fornecedor.id);
  });

  it("listarInsumos devolve null quando nao ha preferencia", async () => {
    const tenant = await montarTenant("test-insf-t2");
    await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Farinha", unidadeBase: "g" },
    });

    const res = mockRes();
    await listarInsumos({ params: { tenantSlug: tenant.slug } } as any, res);
    expect(res.body[0].fornecedorPadraoId).toBeNull();
  });

  it("criarInsumo recusa 400 fornecedor de outro tenant", async () => {
    const t1 = await montarTenant("test-insf-t3");
    const t2 = await montarTenant("test-insf-t4");
    const forasteiro = await montarFornecedor(t2.id, "De outro");

    const res = mockRes();
    await criarInsumo(
      {
        params: { tenantSlug: t1.slug },
        body: {
          nome: "Molho",
          unidadeBase: "ml",
          fornecedorPadraoId: forasteiro.id,
        },
      } as any,
      res
    );

    expect(res.statusCode).toBe(400);
    const insumos = await prismaTest.insumo.findMany({
      where: { tenantId: t1.id },
    });
    expect(insumos).toHaveLength(0);
  });

  it("atualizarInsumo troca e limpa a preferencia", async () => {
    const tenant = await montarTenant("test-insf-t5");
    const alfa = await montarFornecedor(tenant.id, "Alfa upd");
    const beta = await montarFornecedor(tenant.id, "Beta upd");
    const insumo = await prismaTest.insumo.create({
      data: {
        tenantId: tenant.id,
        nome: "Bacon",
        unidadeBase: "g",
        fornecedorPadraoId: alfa.id,
      },
    });

    const resTroca = mockRes();
    await atualizarInsumo(
      {
        params: { tenantSlug: tenant.slug, id: String(insumo.id) },
        body: { fornecedorPadraoId: beta.id },
      } as any,
      resTroca
    );
    expect(resTroca.statusCode).toBe(200);
    expect(
      (await prismaTest.insumo.findUnique({ where: { id: insumo.id } }))
        ?.fornecedorPadraoId
    ).toBe(beta.id);

    // null explicito limpa; ausente nao mexeria.
    const resLimpa = mockRes();
    await atualizarInsumo(
      {
        params: { tenantSlug: tenant.slug, id: String(insumo.id) },
        body: { fornecedorPadraoId: null },
      } as any,
      resLimpa
    );
    expect(
      (await prismaTest.insumo.findUnique({ where: { id: insumo.id } }))
        ?.fornecedorPadraoId
    ).toBeNull();
  });

  it("atualizarInsumo recusa 400 fornecedor de outro tenant", async () => {
    const t1 = await montarTenant("test-insf-t6");
    const t2 = await montarTenant("test-insf-t7");
    const forasteiro = await montarFornecedor(t2.id, "Forasteiro upd");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: t1.id, nome: "Azeite", unidadeBase: "ml" },
    });

    const res = mockRes();
    await atualizarInsumo(
      {
        params: { tenantSlug: t1.slug, id: String(insumo.id) },
        body: { fornecedorPadraoId: forasteiro.id },
      } as any,
      res
    );

    expect(res.statusCode).toBe(400);
    expect(
      (await prismaTest.insumo.findUnique({ where: { id: insumo.id } }))
        ?.fornecedorPadraoId
    ).toBeNull();
  });
});
