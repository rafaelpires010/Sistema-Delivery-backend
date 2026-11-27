import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { recalcularDisponibilidade } from "./recalcularDisponibilidade";

const D = (n: string | number) => new Prisma.Decimal(n);

let tenantId: number;
let insumoId: number;
let comFicha: number;
let semFicha: number;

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
  comFicha = (await prismaTest.product.create({
    data: { nome: "Pizza", preco: 50, id_tenant: tenantId, id_category: cat.id },
  })).id;
  semFicha = (await prismaTest.product.create({
    data: { nome: "Refrigerante", preco: 8, id_tenant: tenantId, id_category: cat.id },
  })).id;
  await prismaTest.fichaTecnica.create({
    data: { tenantId, productId: comFicha, itens: { create: { insumoId, quantidade: D(100) } } },
  });
});

async function entrada(qtd: number) {
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{ insumoId, quantidade: D(qtd), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.02") }], { tenantId })
  );
}

async function saida(qtd: number) {
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{ insumoId, quantidade: D(-qtd), tipo: "SAIDA_VENDA" }], { tenantId })
  );
}

const disponivel = async (id: number) =>
  (await prismaTest.product.findUnique({ where: { id } }))!.disponivel;

describe("recalcularDisponibilidade", () => {
  it("com saldo suficiente o produto continua disponivel", async () => {
    await entrada(1000);

    await prismaTest.$transaction((tx) => recalcularDisponibilidade(tx, tenantId, [insumoId]));

    expect(await disponivel(comFicha)).toBe(true);
  });

  it("quando o saldo nao cobre uma unidade o produto fica indisponivel", async () => {
    await entrada(1000);
    await saida(950); // sobram 50, e a ficha pede 100

    await prismaTest.$transaction((tx) => recalcularDisponibilidade(tx, tenantId, [insumoId]));

    expect(await disponivel(comFicha)).toBe(false);
  });

  it("reposto o insumo, o produto volta sozinho", async () => {
    // O contrario de escrever em `ativo`: aqui o sistema pode religar sem
    // risco de desfazer uma decisao do lojista, porque a decisao dele mora
    // noutra coluna.
    await entrada(1000);
    await saida(950);
    await prismaTest.$transaction((tx) => recalcularDisponibilidade(tx, tenantId, [insumoId]));
    expect(await disponivel(comFicha)).toBe(false);

    await entrada(500);
    await prismaTest.$transaction((tx) => recalcularDisponibilidade(tx, tenantId, [insumoId]));

    expect(await disponivel(comFicha)).toBe(true);
  });

  it("nao toca em produto sem ficha tecnica", async () => {
    await entrada(1000);
    await saida(1000);

    await prismaTest.$transaction((tx) => recalcularDisponibilidade(tx, tenantId, [insumoId]));

    expect(await disponivel(semFicha)).toBe(true);
  });

  it("nao mexe no `ativo` do lojista", async () => {
    await prismaTest.product.update({ where: { id: comFicha }, data: { ativo: false } });
    await entrada(1000);

    await prismaTest.$transaction((tx) => recalcularDisponibilidade(tx, tenantId, [insumoId]));

    const p = await prismaTest.product.findUnique({ where: { id: comFicha } });
    expect(p!.ativo).toBe(false);
    expect(p!.disponivel).toBe(true);
  });
});
