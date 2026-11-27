import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../../test/db";

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

describe("Fornecedor — garantias do banco", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("RESTRICT impede excluir fornecedor com lote", async () => {
    const tenant = await montarTenant("test-restrict-t1");
    const fornecedor = await prismaTest.fornecedor.create({
      data: {
        tenantId: tenant.id,
        nome: "Alfa",
        pessoaContato: "Joao",
        email: "a@a.com",
        telefone: "1",
        tipo: "Distribuidor",
      },
    });
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });
    await prismaTest.stockLote.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        quantidade: 10,
        quantidadeInicial: 10,
        custoUnitario: 1,
        fornecedorId: fornecedor.id,
      },
    });

    await expect(
      prismaTest.fornecedor.delete({ where: { id: fornecedor.id } })
    ).rejects.toThrow();

    const lote = await prismaTest.stockLote.findFirst({
      where: { insumoId: insumo.id },
    });
    expect(lote?.fornecedorId).toBe(fornecedor.id);
  });

  it("SET NULL limpa a preferencia do insumo ao excluir fornecedor sem lote", async () => {
    const tenant = await montarTenant("test-restrict-t2");
    const fornecedor = await prismaTest.fornecedor.create({
      data: {
        tenantId: tenant.id,
        nome: "Beta",
        pessoaContato: "Ana",
        email: "b@b.com",
        telefone: "2",
        tipo: "Produtor",
      },
    });
    const insumo = await prismaTest.insumo.create({
      data: {
        tenantId: tenant.id,
        nome: "Farinha",
        unidadeBase: "g",
        fornecedorPadraoId: fornecedor.id,
      },
    });

    await prismaTest.fornecedor.delete({ where: { id: fornecedor.id } });

    const depois = await prismaTest.insumo.findUnique({
      where: { id: insumo.id },
    });
    expect(depois?.fornecedorPadraoId).toBeNull();
  });

  it("dois fornecedores sem CNPJ convivem no mesmo tenant", async () => {
    const tenant = await montarTenant("test-restrict-t3");
    await prismaTest.fornecedor.create({
      data: {
        tenantId: tenant.id,
        nome: "Sem CNPJ 1",
        pessoaContato: "X",
        email: "x@x.com",
        telefone: "3",
        tipo: "Atacadista",
        cnpj: null,
      },
    });
    await expect(
      prismaTest.fornecedor.create({
        data: {
          tenantId: tenant.id,
          nome: "Sem CNPJ 2",
          pessoaContato: "Y",
          email: "y@y.com",
          telefone: "4",
          tipo: "Atacadista",
          cnpj: null,
        },
      })
    ).resolves.toBeTruthy();
  });
});
