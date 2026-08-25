import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { estornarPedido } from "./estornarPedido";

const D = (n: string | number) => new Prisma.Decimal(n);

describe("estornarPedido", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("devolve ao estoque a quantidade que saiu", async () => {
    const { tenantId, queijoId, orderId } = await pedidoComBaixa();

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("1000"); // 1000 - 400 + 400
  });

  it("usa o custo da linha original, não o custo médio atual", async () => {
    const { tenantId, queijoId, orderId } = await pedidoComBaixa();

    // Compra que muda o custo médio DEPOIS da venda
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.20") }],
        { tenantId }));

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estorno = await prismaTest.stockMovement.findFirst({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" },
    });
    // custo da venda original era 0.05, não o médio atual
    expect(estorno!.custoUnitario.toFixed(2)).toBe("0.05");
  });

  it("estornar duas vezes falha na constraint e não duplica o saldo", async () => {
    const { tenantId, queijoId, orderId } = await pedidoComBaixa();

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    // Asserção específica: precisa ser a violação da constraint única
    // (orderId, insumoId, tipo), não qualquer erro — um .rejects.toThrow()
    // sem argumento passaria até com um timeout de transação.
    let erro: unknown;
    try {
      await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    } catch (e) {
      erro = e;
    }
    expect(erro).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((erro as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("1000"); // não 1400 (dobrado)
  });

  it("pedido sem movimento de venda não faz nada", async () => {
    const { tenantId } = await pedidoComBaixa();
    const fp = await prismaTest.formasPagamento.findFirstOrThrow();
    const vazio = await prismaTest.order.create({
      data: { id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
              shippingPrice: 0, preco: 0, subtotal: 0, status: "preparing",
              origem: "DELIVERY", tempo_estimado: 30 },
    });

    await prismaTest.$transaction((tx) => estornarPedido(tx, vazio.id, tenantId));

    expect(await prismaTest.stockMovement.count({
      where: { orderId: vazio.id },
    })).toBe(0);
  });
});

async function pedidoComBaixa() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const queijo = await prismaTest.insumo.create({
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

  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx,
      [{ insumoId: queijo.id, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
      { tenantId: tenant.id }));
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx,
      [{ insumoId: queijo.id, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
      { tenantId: tenant.id, orderId: order.id }));

  return { tenantId: tenant.id, queijoId: queijo.id, orderId: order.id };
}
