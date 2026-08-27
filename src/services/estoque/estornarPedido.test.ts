import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { estornarPedido } from "./estornarPedido";

const D = (n: string | number) => new Prisma.Decimal(n);

/** Venda de 350 atravessando dois lotes: 200 @ 0,20 (vence antes) e 150 @ 0,10. */
async function vendaEmDoisLotes() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  const fp = await prismaTest.formasPagamento.create({
    data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId: tenant.id },
  });
  const order = await prismaTest.order.create({
    data: { id_tenant: tenant.id, formaPagamentoId: fp.id, troco: 0,
            shippingPrice: 0, preco: 70, subtotal: 70, status: "preparing",
            origem: "DELIVERY", tempo_estimado: 30 },
  });

  // lote que vence DEPOIS, criado primeiro
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(300), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
    }], { tenantId: tenant.id }));
  // lote que vence ANTES
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(200), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.20"), validade: new Date("2026-09-01"),
    }], { tenantId: tenant.id }));
  // venda: esgota o de 200 e tira 150 do de 300
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(-350), tipo: "SAIDA_VENDA",
    }], { tenantId: tenant.id, orderId: order.id }));

  return { tenantId: tenant.id, insumoId: insumo.id, orderId: order.id };
}

/** Só os lotes reais — o lote virtual (semOrigem: true) não é o que este
 * teste quer inspecionar, e é criado eagerly por travarLotesDoInsumo no
 * primeiro movimento do insumo (ver aplicarMovimentos.ts). */
async function saldoPorLote(insumoId: number) {
  const lotes = await prismaTest.stockLote.findMany({
    where: { insumoId, semOrigem: false }, orderBy: { id: "asc" },
  });
  return lotes.map((l) => l.quantidade.toString());
}

describe("estornarPedido com lotes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("devolve a CADA lote original, com o custo daquele lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    expect(await saldoPorLote(insumoId)).toEqual(["150", "0"]);

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estornos = await prismaTest.stockMovement.findMany({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" }, orderBy: { id: "asc" },
    });
    expect(estornos).toHaveLength(2);
    expect(estornos.every((e) => e.loteId !== null)).toBe(true);
    // cada estorno carrega o custo do lote que foi consumido
    expect(estornos.map((e) => e.custoUnitario.toFixed(2)).sort())
      .toEqual(["0.10", "0.20"]);
    // os dois lotes voltam ao saldo anterior a venda
    expect(await saldoPorLote(insumoId)).toEqual(["300", "200"]);
  });

  it("usa o custo da linha original, nao o custo atual do lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    // compra nova, custo bem diferente, DEPOIS da venda
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.90"), validade: new Date("2027-01-01"),
      }], { tenantId }));

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estornos = await prismaTest.stockMovement.findMany({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" },
    });
    // 0,90 nao pode aparecer: estornar ao custo novo inventaria lucro
    expect(estornos.some((e) => e.custoUnitario.toFixed(2) === "0.90")).toBe(false);
  });

  it("segundo estorno viola a constraint por lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    const depoisDoPrimeiro = await saldoPorLote(insumoId);

    let erro: unknown;
    try {
      await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    } catch (e) { erro = e; }

    expect(erro).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((erro as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
    // nada aplicado pela metade
    expect(await saldoPorLote(insumoId)).toEqual(depoisDoPrimeiro);
  });

  it("pedido sem movimento de venda nao faz nada", async () => {
    const { tenantId } = await vendaEmDoisLotes();
    const fp = await prismaTest.formasPagamento.findFirstOrThrow();
    const vazio = await prismaTest.order.create({
      data: { id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
              shippingPrice: 0, preco: 0, subtotal: 0, status: "preparing",
              origem: "DELIVERY", tempo_estimado: 30 },
    });

    await prismaTest.$transaction((tx) => estornarPedido(tx, vazio.id, tenantId));

    expect(await prismaTest.stockMovement.count({ where: { orderId: vazio.id } })).toBe(0);
  });
});
