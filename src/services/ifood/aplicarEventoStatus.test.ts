import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest } from "../../test/db";
import { aplicarMovimentos } from "../estoque/aplicarMovimentos";

const D = (n: string | number) => new Prisma.Decimal(n);
import { aplicarEventoStatus } from "./aplicarEventoStatus";

const IFOOD_ID = "ca72f1d8-7c5d-4fd0-85e1-7025d627e89b";
let orderId: number;
let tenantId: number;

beforeEach(async () => {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "StockLote", "Stock", "FichaTecnicaItem", "FichaTecnica", "Insumo", "Fornecedor", "Order_Product", "OrderAddress", "Order_User", "Order_Status", "Order", "formasPagamento", "Tenant" RESTART IDENTITY CASCADE`
  );
  const t = await prismaTest.tenant.create({
    data: { slug: "loja-teste", nome: "Loja Teste", main_color: "#000", OnClose: false },
  });
  const f = await prismaTest.formasPagamento.create({
    data: { nome: "Credito", tipo: "cartao", tenantId: t.id },
  });
  tenantId = t.id;
  const o = await prismaTest.order.create({
    data: {
      id_tenant: t.id, formaPagamentoId: f.id, ifoodOrderId: IFOOD_ID,
      status: "received", origem: "IFOOD", isTest: true, is_retirada: false,
      preco: 27, subtotal: 21, shippingPrice: 5, troco: 0, tempo_estimado: 0,
      statuses: { create: { status: "received", created_at: new Date() } },
    },
  });
  orderId = o.id;
});

describe("aplicarEventoStatus", () => {
  it("CONFIRMED move o pedido para preparing e registra no historico", async () => {
    const r = await aplicarEventoStatus(prismaTest, {
      ifoodOrderId: IFOOD_ID,
      evento: "CONFIRMED",
    });

    expect(r.aplicado).toBe(true);
    expect(r.status).toBe("preparing");

    const o = await prismaTest.order.findUnique({
      where: { id: orderId },
      include: { statuses: true },
    });
    expect(o!.status).toBe("preparing");
    expect(o!.statuses.map((s) => s.status)).toEqual(["received", "preparing"]);
  });

  it("evento que nao avanca o status nao escreve historico", async () => {
    // O polling reentrega evento sem acknowledgment. Aplicar duas vezes o
    // mesmo CONFIRMED encheria o historico de linhas repetidas.
    await aplicarEventoStatus(prismaTest, { ifoodOrderId: IFOOD_ID, evento: "CONFIRMED" });
    const r = await aplicarEventoStatus(prismaTest, { ifoodOrderId: IFOOD_ID, evento: "CONFIRMED" });

    expect(r.aplicado).toBe(false);

    const o = await prismaTest.order.findUnique({
      where: { id: orderId }, include: { statuses: true },
    });
    expect(o!.statuses).toHaveLength(2);
  });

  it("evento de pedido que nao ingerimos nao faz nada", async () => {
    const r = await aplicarEventoStatus(prismaTest, {
      ifoodOrderId: "pedido-que-nao-existe",
      evento: "CONFIRMED",
    });

    expect(r.aplicado).toBe(false);
  });

  it("CANCELLED vindo do iFood devolve o estoque", async () => {
    // Agora que a ingestao baixa estoque, o cancelamento precisa devolver.
    // Sem isso, cada pedido cancelado pelo iFood vira um vazamento silencioso:
    // o insumo sai da contagem e nunca volta.
    const insumo = await prismaTest.insumo.create({
      data: { tenantId, nome: "Queijo", unidadeBase: "g" },
    });
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(
        tx,
        [{ insumoId: insumo.id, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.02") }],
        { tenantId }
      )
    );
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(
        tx,
        [{ insumoId: insumo.id, quantidade: D(-100), tipo: "SAIDA_VENDA" }],
        { tenantId, orderId }
      )
    );
    expect((await prismaTest.stock.findFirst({ where: { insumoId: insumo.id } }))!.quantidade.toString()).toBe("900");

    await aplicarEventoStatus(prismaTest, { ifoodOrderId: IFOOD_ID, evento: "CANCELLED" });

    const s = await prismaTest.stock.findFirst({ where: { insumoId: insumo.id } });
    expect(s!.quantidade.toString()).toBe("1000");
  });
});
