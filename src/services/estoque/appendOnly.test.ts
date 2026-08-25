import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";

async function criarTenantEInsumo() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" },
    update: {},
    create: {
      slug: "test-estoque",
      nome: "Test Estoque",
      main_color: "#000000",
      OnClose: false,
    },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { tenant, insumo };
}

describe("StockMovement é append-only", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("recusa UPDATE", async () => {
    const { tenant, insumo } = await criarTenantEInsumo();
    const mov = await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "ENTRADA_COMPRA",
        quantidade: new Prisma.Decimal(100),
        custoUnitario: new Prisma.Decimal("0.05"),
        saldoApos: new Prisma.Decimal(100),
      },
    });

    await expect(
      prismaTest.stockMovement.update({
        where: { id: mov.id },
        data: { quantidade: new Prisma.Decimal(999) },
      })
    ).rejects.toThrow(/append-only/i);
  });

  it("recusa DELETE", async () => {
    const { tenant, insumo } = await criarTenantEInsumo();
    const mov = await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "PERDA",
        quantidade: new Prisma.Decimal(-10),
        custoUnitario: new Prisma.Decimal("0.05"),
        saldoApos: new Prisma.Decimal(90),
        motivo: "vencido",
      },
    });

    await expect(
      prismaTest.stockMovement.delete({ where: { id: mov.id } })
    ).rejects.toThrow(/append-only/i);
  });

  it("aceita INSERT normalmente", async () => {
    const { tenant, insumo } = await criarTenantEInsumo();
    const mov = await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "SAIDA_VENDA",
        quantidade: new Prisma.Decimal(-400),
        custoUnitario: new Prisma.Decimal("0.042"),
        saldoApos: new Prisma.Decimal(-400),
      },
    });
    expect(mov.id).toBeGreaterThan(0);
  });
});
