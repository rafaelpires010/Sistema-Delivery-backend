import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";

const D = (n: string | number) => new Prisma.Decimal(n);

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { tenantId: tenant.id, queijoId: queijo.id };
}

async function saldoInsumo(insumoId: number) {
  const s = await prismaTest.stock.findUnique({ where: { insumoId } });
  return s?.quantidade.toString() ?? null;
}

describe("aplicarMovimentos com lotes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("entrada CRIA um lote, nao soma em lote existente", async () => {
    const { tenantId, queijoId } = await cenario();

    for (const custo of ["0.04", "0.06"]) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(1000),
          tipo: "ENTRADA_COMPRA", custoUnitario: D(custo),
        }], { tenantId }));
    }

    const lotes = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId }, orderBy: { id: "asc" },
    });
    expect(lotes).toHaveLength(2);
    expect(lotes.map((l) => l.custoUnitario.toFixed(2))).toEqual(["0.04", "0.06"]);
    expect(await saldoInsumo(queijoId)).toBe("2000");
  });

  it("saida ATRAVESSA lotes em ordem FEFO, um movimento por lote", async () => {
    const { tenantId, queijoId } = await cenario();

    // lote que vence depois, criado primeiro
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(300), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
      }], { tenantId }));
    // lote que vence antes
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(200), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.20"), validade: new Date("2026-09-01"),
      }], { tenantId }));

    // consome 350: esgota o de 200 (vence antes) e tira 150 do de 300
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-350), tipo: "SAIDA_VENDA",
      }], { tenantId }));

    const saidas = await prismaTest.stockMovement.findMany({
      where: { insumoId: queijoId, tipo: "SAIDA_VENDA" },
      orderBy: { id: "asc" },
    });
    expect(saidas).toHaveLength(2);
    // primeiro o lote que vence antes, ao custo DELE
    expect(saidas[0].quantidade.toString()).toBe("-200");
    expect(saidas[0].custoUnitario.toFixed(2)).toBe("0.20");
    expect(saidas[1].quantidade.toString()).toBe("-150");
    expect(saidas[1].custoUnitario.toFixed(2)).toBe("0.10");
    expect(await saldoInsumo(queijoId)).toBe("150");
  });

  it("saida sem cobertura cria o lote virtual UMA vez e vai a negativo", async () => {
    const { tenantId, queijoId } = await cenario();

    for (let i = 0; i < 2; i++) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(-100), tipo: "SAIDA_VENDA",
        }], { tenantId }));
    }

    const virtuais = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtuais).toHaveLength(1);
    expect(virtuais[0].quantidade.toString()).toBe("-200");
    expect(await saldoInsumo(queijoId)).toBe("-200");
  });

  it("compra posterior NAO abate o lote virtual", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA",
      }], { tenantId }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(1000),
        tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      }], { tenantId }));

    const virtual = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    // permanece negativo: esconder isso apagaria a evidencia da venda sem cobertura
    expect(virtual.quantidade.toString()).toBe("-400");
    expect(await saldoInsumo(queijoId)).toBe("600");
  });

  it("ajuste POSITIVO vai para o lote virtual", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(500), tipo: "AJUSTE_INVENTARIO",
        custoUnitario: D(0),
      }], { tenantId, motivo: "contagem" }));

    const virtual = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtual.quantidade.toString()).toBe("500");
    expect(virtual.validade).toBeNull();
  });

  it("entrada sem custoUnitario e rejeitada com mensagem clara", async () => {
    const { tenantId, queijoId } = await cenario();
    await expect(
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(100), tipo: "ENTRADA_COMPRA",
        }], { tenantId }))
    ).rejects.toThrow(/exige custoUnitario/);
  });

  it("rollback nao deixa lote nem movimento orfao", async () => {
    const { tenantId, queijoId } = await cenario();
    await expect(
      prismaTest.$transaction(async (tx) => {
        await aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(1000),
          tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
        }], { tenantId });
        throw new Error("aborta de proposito");
      })
    ).rejects.toThrow("aborta de proposito");

    expect(await prismaTest.stockLote.count()).toBe(0);
    expect(await prismaTest.stockMovement.count()).toBe(0);
    expect(await prismaTest.stock.count()).toBe(0);
  });

  it("duas transacoes concorrentes no mesmo insumo multi-lote nao perdem update", async () => {
    const { tenantId, queijoId } = await cenario();
    for (const v of ["2026-09-01", "2026-10-01"]) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(300), tipo: "ENTRADA_COMPRA",
          custoUnitario: D("0.05"), validade: new Date(v),
        }], { tenantId }));
    }

    const sair = () => prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA",
      }], { tenantId }), { timeout: 15000 });

    await Promise.all([sair(), sair()]);

    // 600 - 800 = -200: sobra no virtual
    expect(await saldoInsumo(queijoId)).toBe("-200");
    const soma = await prismaTest.$queryRawUnsafe<{ total: string }[]>(`
      SELECT COALESCE(SUM(quantidade),0)::text AS total
      FROM "StockMovement" WHERE "insumoId" = ${queijoId}
    `);
    expect(soma[0].total).toBe("-200.000000");
  });
});
