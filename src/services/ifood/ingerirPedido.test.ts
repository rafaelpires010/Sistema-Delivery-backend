import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../../test/db";
import { ingerirPedido } from "./ingerirPedido";
import { mapearPedido } from "./mapearPedido";
import pedidoReal from "./__fixtures__/pedidoPlaced.json";

let tenantId: number;
let formaPagamentoId: number;

beforeEach(async () => {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "Order_Product", "OrderAddress", "Order_User", "Order_Status", "Order", "formasPagamento", "Tenant" RESTART IDENTITY CASCADE`
  );
  const t = await prismaTest.tenant.create({
    data: { slug: "loja-teste", nome: "Loja Teste", main_color: "#000", OnClose: false },
  });
  tenantId = t.id;
  const f = await prismaTest.formasPagamento.create({
    data: { nome: "Credito", tipo: "cartao", tenantId },
  });
  formaPagamentoId = f.id;
});

const mapeado = () => mapearPedido(pedidoReal as any, () => null);

describe("ingerirPedido", () => {
  it("grava o pedido com itens, endereco e cliente", async () => {
    const r = await ingerirPedido(prismaTest, {
      tenantId,
      formaPagamentoId,
      ifoodOrderId: "ca72f1d8-7c5d-4fd0-85e1-7025d627e89b",
      mapeado: mapeado(),
    });

    expect(r.criado).toBe(true);

    const salvo = await prismaTest.order.findUnique({
      where: { id: r.orderId },
      include: { products: true, orderAddress: true, order_user: true },
    });

    expect(salvo!.origem).toBe("IFOOD");
    expect(salvo!.isTest).toBe(true);
    expect(salvo!.preco).toBe(27);
    expect(salvo!.products).toHaveLength(2);
    expect(salvo!.products[0].id_produto).toBeNull();
    expect(salvo!.orderAddress!.rua).toBe("Rua TESTE");
    expect(salvo!.order_user!.telefone).toBe("0800 705 3040 ramal 28177958");
  });

  it("ingerir o mesmo pedido duas vezes nao duplica", async () => {
    // O polling reentrega evento sem acknowledgment. A segunda chamada precisa
    // ser inofensiva, nao criar um segundo pedido na tela do operador.
    const args = {
      tenantId,
      formaPagamentoId,
      ifoodOrderId: "ca72f1d8-7c5d-4fd0-85e1-7025d627e89b",
      mapeado: mapeado(),
    };

    const primeira = await ingerirPedido(prismaTest, args);
    const segunda = await ingerirPedido(prismaTest, args);

    expect(primeira.criado).toBe(true);
    expect(segunda.criado).toBe(false);
    expect(segunda.orderId).toBe(primeira.orderId);
    expect(await prismaTest.order.count()).toBe(1);
  });
});
