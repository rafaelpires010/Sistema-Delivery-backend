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

async function montarVinculo(slug: string, email: string) {
  const tenant = await montarTenant(slug);
  const user = await prismaTest.user.upsert({
    where: { email },
    update: {},
    create: { nome: "U", telefone: "0", email, senha: "x" },
  });
  const vinculo = await prismaTest.userTenant.upsert({
    where: { userId_tenantId: { userId: user.id, tenantId: tenant.id } },
    update: {},
    create: { userId: user.id, tenantId: tenant.id },
  });
  return { tenant, vinculo };
}

describe("autor do movimento", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("grava userTenantId na entrada manual", async () => {
    const { tenant, vinculo } = await montarVinculo(
      "test-autor-t1",
      "autor@test.com"
    );
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });

    const req: any = {
      params: { tenantSlug: tenant.slug },
      body: {
        insumoId: insumo.id,
        quantidade: "1000",
        fatorConversao: "1",
        custoTotal: "50",
      },
      userTenantId: vinculo.id,
    };
    const res = mockRes();

    await registrarEntrada(req, res);

    expect(res.statusCode).toBe(201);
    const movimentos = await prismaTest.stockMovement.findMany({
      where: { insumoId: insumo.id },
    });
    expect(movimentos).toHaveLength(1);
    expect(movimentos[0].userTenantId).toBe(vinculo.id);
  });

  it("aceita entrada sem userTenantId sem estourar", async () => {
    // O caminho do pedido do cliente (orderController) nao tem operador:
    // userTenantId fica null de proposito. Este teste fixa que ausencia
    // nao e erro.
    const tenant = await montarTenant("test-autor-t2");
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Farinha", unidadeBase: "g" },
    });

    const req: any = {
      params: { tenantSlug: tenant.slug },
      body: {
        insumoId: insumo.id,
        quantidade: "500",
        fatorConversao: "1",
        custoTotal: "10",
      },
    };
    const res = mockRes();

    await registrarEntrada(req, res);

    expect(res.statusCode).toBe(201);
    const movimentos = await prismaTest.stockMovement.findMany({
      where: { insumoId: insumo.id },
    });
    expect(movimentos[0].userTenantId).toBeNull();
  });
});
