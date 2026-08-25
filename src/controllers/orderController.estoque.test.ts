import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { consumoDoCarrinho, explodirFicha } from "../services/estoque/explodirFicha";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
import { createOrder } from "./orderController";
import type { FichaResolvida } from "../services/estoque/types";

const D = (n: string | number) => new Prisma.Decimal(n);

function mockRes() {
  const res: any = {};
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    res.body = body;
    return res;
  };
  return res;
}

describe("baixa de estoque na criação do pedido", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("um pedido com 2 pizzas + queijo extra gera UM movimento de queijo", async () => {
    const { tenantId, queijoId, pizzaId, extraId, fichas } = await montarCardapio();

    const cart = [{
      product: { id: pizzaId, selectedComplements: [{ product: { id: extraId } }] },
      qt: 2,
    }];
    const consumo = explodirFicha(consumoDoCarrinho(cart), fichas);

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [...consumo].map(([insumoId, quantidade]) => ({
          insumoId, quantidade: quantidade.negated(), tipo: "SAIDA_VENDA" as const,
        })),
        { tenantId }));

    const movsQueijo = await prismaTest.stockMovement.findMany({
      where: { insumoId: queijoId },
    });
    expect(movsQueijo).toHaveLength(1);
    // 2 pizzas * 200g + 2 extras * 50g = 500g
    expect(movsQueijo[0].quantidade.toString()).toBe("-500");
  });

  it("se o pedido falhar, nenhum estoque é baixado", async () => {
    const { tenantId, queijoId, pizzaId, fichas } = await montarCardapio();
    const consumo = explodirFicha(
      consumoDoCarrinho([{ product: { id: pizzaId }, qt: 1 }]), fichas);

    await expect(
      prismaTest.$transaction(async (tx) => {
        await aplicarMovimentos(tx,
          [...consumo].map(([insumoId, quantidade]) => ({
            insumoId, quantidade: quantidade.negated(), tipo: "SAIDA_VENDA" as const,
          })),
          { tenantId });
        throw new Error("falha ao criar pedido");
      })
    ).rejects.toThrow();

    expect(await prismaTest.stockMovement.count()).toBe(0);
    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo).toBeNull();
  });

  it("rejeita qt <= 0 no carrinho com 400, sem criar pedido nem tocar o estoque", async () => {
    const { tenantId, pizzaId } = await montarCardapio();
    const tenant = await prismaTest.tenant.findUniqueOrThrow({
      where: { id: tenantId },
    });
    const pedidosAntes = await prismaTest.order.count({
      where: { id_tenant: tenantId },
    });

    const req: any = {
      params: { tenantSlug: tenant.slug },
      body: {
        paymentMethodId: 1,
        changeFor: 0,
        cupom: null,
        cart: [{ product: { id: pizzaId }, qt: -5 }],
        shippingValue: 0,
        tempo_estimado: 30,
        is_retirada: true,
      },
      headers: {},
      app: { get: () => null },
    };
    const res = mockRes();

    await createOrder(req, res);

    expect(res.statusCode).toBe(400);
    expect(
      await prismaTest.order.count({ where: { id_tenant: tenantId } })
    ).toBe(pedidosAntes);
    expect(await prismaTest.stockMovement.count()).toBe(0);
  });
});

async function montarCardapio() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Pizzas" },
  });
  const pizza = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: cat.id, nome: "Pizza", preco: 69.9 },
  });
  const extra = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: cat.id, nome: "Queijo Extra",
            preco: 5, isComplement: true },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });

  const fichas = new Map<number, FichaResolvida>([
    [pizza.id, { productId: pizza.id, itens: [{ insumoId: queijo.id, quantidade: D(200) }] }],
    [extra.id, { productId: extra.id, itens: [{ insumoId: queijo.id, quantidade: D(50) }] }],
  ]);

  return { tenantId: tenant.id, queijoId: queijo.id,
           pizzaId: pizza.id, extraId: extra.id, fichas };
}
