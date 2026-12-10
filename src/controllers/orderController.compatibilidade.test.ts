import { describe, it, expect } from "vitest";
import { prismaTest } from "../test/db";
import { agruparEscolhas } from "../services/pedido/agruparEscolhas";
import { createOrder } from "./orderController";

// Payload real da loja em producao: id repetido para dizer "2x".
describe("compatibilidade da loja antiga com o formato novo", () => {
  it("id repetido da loja antiga e quantidade do formato novo convergem", () => {
    const antigo = [
      { id: 7, product: { id: 70, nome: "Bacon", preco: 3 } },
      { id: 7, product: { id: 70, nome: "Bacon", preco: 3 } },
    ];
    const novo = [{ id: 7, quantidade: 2 }];
    expect(agruparEscolhas(antigo)).toEqual(agruparEscolhas(novo));
  });

  it("opcao com id ilegivel devolve 400 e nao cria pedido", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-compat" }, update: {},
      create: { slug: "test-compat", nome: "T", main_color: "#000", OnClose: false },
    });
    const cat = await prismaTest.category.create({
      data: { id_tenant: tenant.id, nome: "C" },
    });
    const prod = await prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: cat.id, nome: "P", preco: 10 },
    });
    const forma = await prismaTest.formasPagamento.create({
      data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
    });
    const antes = await prismaTest.order.count({ where: { id_tenant: tenant.id } });

    const res: any = {
      status(c: number) { res.statusCode = c; return res; },
      json(b: any) { res.body = b; return res; },
    };
    await createOrder(
      {
        params: { tenantSlug: tenant.slug },
        body: {
          paymentMethodId: forma.id, changeFor: 0, cupom: null, shippingValue: 0,
          tempo_estimado: 30, is_retirada: true,
          guestInfo: { nome: "A", email: "a@a.com", telefone: "1" },
          cart: [{ product: { id: prod.id, selectedComplements: [{ id: "abc" }] }, qt: 1 }],
        },
        headers: {},
        app: { get: () => null },
      } as any,
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("Um ou mais complementos selecionados são inválidos.");
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(antes);
  });
});
