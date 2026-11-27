import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { registrarEntrada } from "./movimentoController";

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

describe("entrada por compra com fornecedor", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("grava o fornecedor no lote criado", async () => {
    const tenant = await montarTenant("test-entf-t1");
    const fornecedor = await montarFornecedor(tenant.id, "Alfa");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });

    const res = mockRes();
    await registrarEntrada(
      {
        params: { tenantSlug: tenant.slug },
        body: {
          insumoId: insumo.id,
          quantidade: "1000",
          fatorConversao: "1",
          custoTotal: "50",
          fornecedorId: fornecedor.id,
        },
      } as any,
      res
    );

    expect(res.statusCode).toBe(201);
    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id, semOrigem: false },
    });
    expect(lote?.fornecedorId).toBe(fornecedor.id);
  });

  it("entrada sem fornecedor continua valida", async () => {
    const tenant = await montarTenant("test-entf-t2");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Farinha", unidadeBase: "g" },
    });

    const res = mockRes();
    await registrarEntrada(
      {
        params: { tenantSlug: tenant.slug },
        body: {
          insumoId: insumo.id,
          quantidade: "500",
          fatorConversao: "1",
          custoTotal: "10",
        },
      } as any,
      res
    );

    expect(res.statusCode).toBe(201);
    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id, semOrigem: false },
    });
    expect(lote?.fornecedorId).toBeNull();
  });

  it("recusa 400 fornecedor de outro tenant", async () => {
    const t1 = await montarTenant("test-entf-t3");
    const t2 = await montarTenant("test-entf-t4");
    const forasteiro = await montarFornecedor(t2.id, "De outro tenant");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: t1.id, nome: "Molho", unidadeBase: "ml" },
    });

    const res = mockRes();
    await registrarEntrada(
      {
        params: { tenantSlug: t1.slug },
        body: {
          insumoId: insumo.id,
          quantidade: "100",
          fatorConversao: "1",
          custoTotal: "5",
          fornecedorId: forasteiro.id,
        },
      } as any,
      res
    );

    expect(res.statusCode).toBe(400);
    const lotes = await prismaTest.stockLote.findMany({
      where: { insumoId: insumo.id },
    });
    expect(lotes).toHaveLength(0);
  });

  it("trocar o fornecedorPadrao do insumo nao altera lote nenhum", async () => {
    const tenant = await montarTenant("test-entf-t5");
    const alfa = await montarFornecedor(tenant.id, "Alfa hist");
    const beta = await montarFornecedor(tenant.id, "Beta hist");
    const insumo = await prismaTest.insumo.create({
      data: {
        tenantId: tenant.id,
        nome: "Bacon",
        unidadeBase: "g",
        fornecedorPadraoId: alfa.id,
      },
    });

    await registrarEntrada(
      {
        params: { tenantSlug: tenant.slug },
        body: {
          insumoId: insumo.id,
          quantidade: "200",
          fatorConversao: "1",
          custoTotal: "20",
          fornecedorId: alfa.id,
        },
      } as any,
      mockRes()
    );

    await prismaTest.insumo.update({
      where: { id: insumo.id },
      data: { fornecedorPadraoId: beta.id },
    });

    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id, semOrigem: false },
    });
    // O fato historico permanece Alfa: a preferencia mudou, a compra nao.
    expect(lote?.fornecedorId).toBe(alfa.id);
  });
});
