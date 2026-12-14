import { describe, it, expect } from "vitest";
import { prismaTest } from "../test/db";
import { createOrder } from "./orderController";

/**
 * AS REGRAS DE ESCOLHA VALEM NO SERVIDOR.
 *
 * `min_escolha`, `max_escolha` e `max_por_opcao` existiam so na tela. Um
 * grupo "escolha 2, ate 2 da mesma" deixou o cliente levar 4 unidades — o
 * bug que o lojista relatou. `validarEscolhas` (Task 4) ja sabia dizer que
 * isso e violacao; ninguem a chamava.
 *
 * Contagem: `max_escolha` conta UNIDADES SOMADAS, nao opcoes distintas.
 */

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

const SLUG = "test-regras";
const SLUG_VIZINHO = "test-regras-vizinho";

async function montarLoja(slug: string) {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "C" },
  });
  const pizza = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: cat.id, nome: "Pizza", preco: 50 },
  });
  const carne = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: cat.id,
      nome: "Ponto da carne",
      preco: 0,
      isComplement: true,
    },
  });
  // "escolha ate 2, ate 2 da mesma" — o grupo exato do bug relatado.
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "Ponto",
      titulo: "Como você quer a carne?",
      min_escolha: 0,
      max_escolha: 2,
      max_por_opcao: 2,
      products: { connect: { id: pizza.id } },
    },
  });
  const aoPonto = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: carne.id, precoNoGrupo: 2 },
  });
  const forma = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
  });
  return { tenant, cat, pizza, grupo, aoPonto, forma };
}

async function pedir(tenantSlug: string, formaId: number, cart: any[]) {
  const res = mockRes();
  await createOrder(
    {
      params: { tenantSlug },
      body: {
        paymentMethodId: formaId,
        changeFor: 0,
        cupom: null,
        shippingValue: 0,
        tempo_estimado: 30,
        is_retirada: true,
        guestInfo: { nome: "A", email: "a@a.com", telefone: "1" },
        cart,
      },
      headers: {},
      app: { get: () => null },
    } as any,
    res
  );
  return res;
}

// Sem limpeza entre testes: cada um compara a contagem de pedidos ANTES e
// DEPOIS da chamada, que e o que importa aqui.
describe("regras de escolha valem no servidor", () => {
  it("recusa 4 unidades num grupo de maximo 2", async () => {
    const { tenant, pizza, aoPonto, forma } = await montarLoja(SLUG);

    // Formato da loja antiga: o id repetido e como ela diz "4x".
    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [
            { id: aoPonto.id },
            { id: aoPonto.id },
            { id: aoPonto.id },
            { id: aoPonto.id },
          ],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(400);
  });

  it("aceita 2 unidades da mesma opcao quando max_por_opcao e 2", async () => {
    const { tenant, pizza, aoPonto, forma } = await montarLoja(SLUG);

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: aoPonto.id }, { id: aoPonto.id }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(201);
    expect(res.body.preco).toBeCloseTo(54, 2); // 50 + 2 x 2
  });

  it("a mensagem de erro nomeia o grupo", async () => {
    const { tenant, pizza, aoPonto, forma } = await montarLoja(SLUG);

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: aoPonto.id, quantidade: 4 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(400);
    // `titulo` e o que o cliente le no cardapio; e esse nome que tem de
    // aparecer, nao o `nome` interno do painel nem "complemento 37".
    expect(String(res.body.error)).toContain("Como você quer a carne?");
  });

  it("recusa opcao de outro produto", async () => {
    const { tenant, cat, pizza, forma } = await montarLoja(SLUG);

    // Um grupo que pertence a OUTRO produto da mesma loja.
    const refri = await prismaTest.product.create({
      data: {
        id_tenant: tenant.id,
        id_category: cat.id,
        nome: "Refrigerante",
        preco: 8,
        isComplement: true,
      },
    });
    const outroProduto = await prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: cat.id, nome: "Combo", preco: 30 },
    });
    const grupoAlheio = await prismaTest.complements.create({
      data: {
        id_tenant: tenant.id,
        nome: "Bebida do combo",
        min_escolha: 0,
        max_escolha: 1,
        products: { connect: { id: outroProduto.id } },
      },
    });
    const opcaoAlheia = await prismaTest.complement.create({
      data: { complementsId: grupoAlheio.id, productId: refri.id, precoNoGrupo: 0 },
    });

    const antes = await prismaTest.order.count({ where: { id_tenant: tenant.id } });
    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: opcaoAlheia.id, quantidade: 1 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(400);
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      antes
    );
  });

  it("nao grava pedido nenhum quando a validacao falha", async () => {
    const { tenant, pizza, aoPonto, forma } = await montarLoja(SLUG);
    const antes = await prismaTest.order.count({ where: { id_tenant: tenant.id } });
    const linhasAntes = await prismaTest.order_Product.count();

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: aoPonto.id, quantidade: 4 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(400);
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      antes
    );
    expect(await prismaTest.order_Product.count()).toBe(linhasAntes);
  });

  // Adendo, teste 9: o `findMany` de complementos nao filtra por tenant (esta
  // no backlog). O caminho de escrita e por onde um id estrangeiro entra, e e
  // aqui que ele tem de parar.
  it("recusa id de opcao de outro tenant", async () => {
    const { tenant, pizza, forma } = await montarLoja(SLUG);
    const vizinho = await montarLoja(SLUG_VIZINHO);

    const antes = await prismaTest.order.count({ where: { id_tenant: tenant.id } });
    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          // Opcao real, existente, de OUTRA loja.
          selectedComplements: [{ id: vizinho.aoPonto.id, quantidade: 1 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(400);
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      antes
    );
  });
});
