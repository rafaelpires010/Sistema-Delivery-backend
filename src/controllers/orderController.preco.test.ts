import { describe, it, expect } from "vitest";
import { prismaTest } from "../test/db";
import { createOrder } from "./orderController";

/**
 * O PRECO DO PEDIDO E DO BANCO, NUNCA DO CORPO DA REQUISICAO.
 *
 * O checkout comecava `itemPrice` em `item.product.preco` — um numero que o
 * navegador mandou. As opcoes ja eram relidas do banco, e o comentario do
 * controller afirmava que a conta inteira era "a AUTORIDADE"; o preco do
 * produto nao era. Quem alterasse o corpo pagava o que quisesse.
 *
 * Aqui tambem fica a conta que faltava: o preco de uma opcao vezes QUANTAS
 * unidades dela a linha leva.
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

const SLUG = "test-preco";

async function montar(
  opts: {
    precoNoGrupo?: number | null;
    precoDaPizza?: number;
    precoDoBacon?: number;
  } = {}
) {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "C" },
  });
  const pizza = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: cat.id,
      nome: "Pizza",
      preco: opts.precoDaPizza ?? 59.9,
    },
  });
  const bacon = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: cat.id,
      nome: "Bacon",
      preco: opts.precoDoBacon ?? 3,
      isComplement: true,
    },
  });
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "Adicionais",
      titulo: "Escolha os adicionais",
      min_escolha: 0,
      max_escolha: 4,
      max_por_opcao: 4,
      products: { connect: { id: pizza.id } },
    },
  });
  const opcao = await prismaTest.complement.create({
    data: {
      complementsId: grupo.id,
      productId: bacon.id,
      precoNoGrupo: opts.precoNoGrupo === undefined ? null : opts.precoNoGrupo,
    },
  });
  const forma = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
  });
  return { tenant, pizza, bacon, grupo, opcao, forma };
}

async function pedir(
  tenantSlug: string,
  formaId: number,
  cart: any[]
): Promise<any> {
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

// Cada teste monta produtos e opções próprios e afirma sobre o pedido que
// acabou de criar, por id. Não há limpeza entre testes de propósito: apagar
// pedido esbarra nas FKs de Order_Product/Order_Status e nada aqui depende do
// banco estar vazio.
describe("preço do pedido", () => {
  it("ignora o preco que veio no corpo e usa o do banco", async () => {
    const { tenant, pizza, forma } = await montar();

    // O corpo mente: diz que a pizza custa um centavo.
    const res = await pedir(tenant.slug, forma.id, [
      { product: { id: pizza.id, nome: "Pizza de graça", preco: 0.01 }, qt: 1 },
    ]);

    expect(res.statusCode).toBe(201);
    expect(res.body.preco).toBe(59.9);
    expect(res.body.subtotal).toBe(59.9);

    const linha = await prismaTest.order_Product.findFirstOrThrow({
      where: { id_order: res.body.id },
    });
    expect(linha.preco_produto).toBe(59.9);
    expect(linha.nome_produto).toBe("Pizza");
  });

  it("multiplica o preco da opcao pela quantidade", async () => {
    const { tenant, pizza, forma, opcao } = await montar();

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: opcao.id, quantidade: 2 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(201);
    // 59,90 + 2 x 3,00 — e nao 59,90 + 3,00.
    expect(res.body.preco).toBeCloseTo(65.9, 2);
  });

  it("opcao com precoNoGrupo 0 nao soma, mesmo em quantidade 2", async () => {
    const { tenant, pizza, forma, opcao } = await montar({ precoNoGrupo: 0 });

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: opcao.id, quantidade: 2 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(201);
    expect(res.body.preco).toBeCloseTo(59.9, 2);
  });

  // Adendo, teste 6: o zero sobrevive no caminho de ESCRITA, nao so na soma.
  it("precoNoGrupo 0 grava preco_unitario 0 e soma 0 ao total", async () => {
    const { tenant, pizza, forma, opcao } = await montar({
      precoNoGrupo: 0,
      precoDaPizza: 8,
    });

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: opcao.id, quantidade: 2 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(201);
    expect(res.body.preco).toBeCloseTo(8, 2);

    const linhas = await prismaTest.$queryRawUnsafe<
      { quantidade: number; preco_unitario: number }[]
    >(
      `SELECT opc."quantidade", opc."preco_unitario"
         FROM "Order_Product_Complement" opc
         JOIN "Order_Product" op ON op."id" = opc."id_order_product"
        WHERE op."id_order" = $1`,
      res.body.id
    );
    expect(linhas).toHaveLength(1);
    expect(linhas[0].quantidade).toBe(2);
    expect(linhas[0].preco_unitario).toBe(0);
  });

  // Adendo, teste 7: o preco congela.
  //
  // `precoNoGrupo` 3 sobre um produto de 9 DE PROPOSITO: com os dois iguais,
  // "ignorar o precoNoGrupo e gravar complement.product.preco" passava sem
  // arranhao, e o teste so provava que um numero nao se mexeu sozinho.
  it("o preco_unitario gravado nao acompanha reajuste da opcao", async () => {
    const { tenant, pizza, forma, opcao } = await montar({
      precoNoGrupo: 3,
      precoDoBacon: 9,
    });

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: pizza.id,
          selectedComplements: [{ id: opcao.id, quantidade: 1 }],
        },
        qt: 1,
      },
    ]);
    expect(res.statusCode).toBe(201);
    // 59,90 + 3,00 (o preco DO GRUPO), e nao + 9,00 (o do produto).
    expect(res.body.preco).toBeCloseTo(62.9, 2);

    await prismaTest.complement.update({
      where: { id: opcao.id },
      data: { precoNoGrupo: 99 },
    });
    await prismaTest.product.update({
      where: { id: opcao.productId },
      data: { preco: 77 },
    });

    const linhas = await prismaTest.$queryRawUnsafe<{ preco_unitario: number }[]>(
      `SELECT opc."preco_unitario"
         FROM "Order_Product_Complement" opc
         JOIN "Order_Product" op ON op."id" = opc."id_order_product"
        WHERE op."id_order" = $1`,
      res.body.id
    );
    expect(linhas).toHaveLength(1);
    expect(linhas[0].preco_unitario).toBe(3);

    // E o total do pedido, que e a autoridade, tambem nao se mexe.
    const pedido = await prismaTest.order.findUniqueOrThrow({
      where: { id: res.body.id },
    });
    expect(pedido.preco).toBeCloseTo(62.9, 2);
  });
});
