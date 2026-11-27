import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";

const D = (n: string | number) => new Prisma.Decimal(n);

let tenantId: number;
let insumoId: number;
let produtoId: number;

beforeEach(async () => {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "StockLote", "Stock", "FichaTecnicaItem", "FichaTecnica", "Insumo", "Fornecedor", "Product", "Category", "Tenant" RESTART IDENTITY CASCADE`
  );
  const t = await prismaTest.tenant.create({
    data: { slug: "loja", nome: "Loja", main_color: "#000", OnClose: false },
  });
  tenantId = t.id;
  insumoId = (await prismaTest.insumo.create({
    data: { tenantId, nome: "Queijo", unidadeBase: "g" },
  })).id;
  const cat = await prismaTest.category.create({
    data: { nome: "Lanches", id_tenant: tenantId },
  });
  produtoId = (await prismaTest.product.create({
    data: { nome: "Pizza", preco: 50, id_tenant: tenantId, id_category: cat.id },
  })).id;
  await prismaTest.fichaTecnica.create({
    data: { tenantId, productId: produtoId, itens: { create: { insumoId, quantidade: D(100) } } },
  });
});

const mover = (quantidade: number, tipo: any, extra: any = {}) =>
  prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{ insumoId, quantidade: D(quantidade), tipo, ...extra }], { tenantId })
  );

const disponivel = async () =>
  (await prismaTest.product.findUnique({ where: { id: produtoId } }))!.disponivel;

describe("aplicarMovimentos mantem a disponibilidade em dia", () => {
  it("entrada de compra devolve o produto ao cardapio", async () => {
    // Este e o caso que faltava: lancar uma compra que repoe o insumo tinha que
    // devolver o produto, mas nenhum controller de estoque chamava o recalculo.
    // Com a regra dentro do aplicarMovimentos, nao ha call site para esquecer.
    await mover(50, "ENTRADA_COMPRA", { custoUnitario: D("0.02") });
    await mover(-40, "SAIDA_VENDA");
    expect(await disponivel()).toBe(false);

    await mover(500, "ENTRADA_COMPRA", { custoUnitario: D("0.02") });

    expect(await disponivel()).toBe(true);
  });

  it("perda que derruba o saldo tira o produto do cardapio", async () => {
    await mover(1000, "ENTRADA_COMPRA", { custoUnitario: D("0.02") });
    expect(await disponivel()).toBe(true);

    await mover(-950, "PERDA");

    expect(await disponivel()).toBe(false);
  });

  it("ajuste de inventario tambem recalcula", async () => {
    await mover(1000, "ENTRADA_COMPRA", { custoUnitario: D("0.02") });

    await mover(-960, "AJUSTE_INVENTARIO");

    expect(await disponivel()).toBe(false);
  });
});
