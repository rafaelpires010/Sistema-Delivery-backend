import { describe, it, expect } from "vitest";
import { prismaTest } from "../test/db";
import {
  getAllOrders,
  getOrderById,
  getGuestOrderByToken,
  getAllOrdersByUserAndTenant,
  updateOrderStatus,
} from "./orderController";

/**
 * AS LISTAGENS DE PEDIDO TRAZEM A QUANTIDADE DA OPCAO.
 *
 * `complements` na resposta era a juncao legada: um par por opcao, sem
 * quantidade. A loja ("pedir de novo") e o painel leem esse campo, entao
 * "2x Cremosinho" voltava como "Cremosinho" e o pedido repetido perdia o 2x
 * em silencio. Agora cada entrada e uma opcao DISTINTA com `quantidade`
 * (por unidade do produto) e `preco_unitario` (congelado).
 *
 * O pedido e montado direto no banco: tem de ter uma linha so na juncao
 * legada (o que o codigo antigo grava na janela de deploy), e o
 * `createOrder` de hoje nao tem como produzi-la.
 */

function mockRes() {
  const res: any = {};
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

async function cenario(comDono = false) {
  const slug = `leitura-opcoes-${Date.now()}`;
  const tenant = await prismaTest.tenant.create({
    data: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "C" },
  });
  const produto = (nome: string, preco: number, isComplement = false) =>
    prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: cat.id, nome, preco, isComplement },
    });
  const lanche = await produto("X-Tudo", 20);
  const cremosinho = await produto("Cremosinho", 2.5, true);
  const cheddar = await produto("Cheddar", 4, true);
  const bacon = await produto("Bacon", 6, true);
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "G",
      titulo: "Escolha",
      min_escolha: 0,
      max_escolha: 9,
      max_por_opcao: 9,
    },
  });
  const opcao = (p: { id: number }) =>
    prismaTest.complement.create({
      data: { complementsId: grupo.id, productId: p.id },
    });
  const opCremosinho = await opcao(cremosinho);
  const opCheddar = await opcao(cheddar);
  const opBacon = await opcao(bacon);
  const forma = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
  });

  const guestToken = `g-${slug}`;
  const dono = comDono
    ? await prismaTest.user.create({
        data: { nome: "U", telefone: "1", email: `${slug}@x.com`, senha: "x" },
      })
    : null;
  const ordem = await prismaTest.order.create({
    data: {
      id_tenant: tenant.id,
      formaPagamentoId: forma.id,
      troco: 0,
      shippingPrice: 0,
      preco: 100,
      subtotal: 100,
      status: "pending",
      origem: "DELIVERY",
      tempo_estimado: 30,
      is_retirada: true,
      guestToken,
      guestTokenExpiry: new Date(Date.now() + 3600_000),
      id_user: dono?.id ?? null,
    },
  });
  const linha = (quantidade: number, legado: number[]) =>
    prismaTest.order_Product.create({
      data: {
        id_order: ordem.id,
        id_produto: lanche.id,
        nome_produto: "X-Tudo",
        preco_produto: 20,
        quantidade,
        complements: { connect: legado.map((id) => ({ id })) },
      },
    });
  // Linha 1: nova, 2 cremosinhos + 1 cheddar, 2 lanches.
  const l1 = await linha(2, [opCremosinho.id, opCheddar.id]);
  for (const [id, q, preco] of [
    [opCremosinho.id, 2, 1.75],
    [opCheddar.id, 1, 4],
  ]) {
    await prismaTest.$executeRawUnsafe(
      `INSERT INTO "Order_Product_Complement"
         ("id_order_product", "id_complement", "quantidade", "preco_unitario")
       VALUES ($1, $2, $3, $4)`,
      l1.id,
      id,
      q,
      preco
    );
  }
  // Linha 2: so na legada (codigo antigo).
  const l2 = await linha(1, [opBacon.id]);
  return { tenant, ordem, dono, l1, l2, guestToken, opCremosinho, opCheddar, opBacon };
}

function resumo(order: any) {
  const linhas = [...order.products].sort((a: any, b: any) => a.id - b.id);
  return linhas.map((l: any) =>
    l.complements
      .map((c: any) => ({
        nome: c.product.nome,
        quantidade: c.quantidade,
        preco_unitario: c.preco_unitario,
      }))
      .sort((a: any, b: any) => a.nome.localeCompare(b.nome))
  );
}

const ESPERADO = [
  [
    { nome: "Cheddar", quantidade: 1, preco_unitario: 4 },
    // 1,75 e o congelado; o produto custa 2,50 hoje.
    { nome: "Cremosinho", quantidade: 2, preco_unitario: 1.75 },
  ],
  [{ nome: "Bacon", quantidade: 1, preco_unitario: 6 }],
];

describe("os leitores de pedido trazem a quantidade da opção", () => {
  it("detalhe do pedido: uma entrada por opção distinta, com quantidade e preço congelado", async () => {
    const c = await cenario();
    const res = mockRes();
    await getOrderById(
      { params: { id: String(c.ordem.id), tenantSlug: c.tenant.slug } } as any,
      res
    );
    expect(res.statusCode).toBe(200);
    expect(resumo(res.body)).toEqual(ESPERADO);
  });

  it("a opção continua com o produto dentro (o 'pedir de novo' da loja lê id e product)", async () => {
    const c = await cenario();
    const res = mockRes();
    await getOrderById(
      { params: { id: String(c.ordem.id), tenantSlug: c.tenant.slug } } as any,
      res
    );
    const l1 = res.body.products.find((p: any) => p.id === c.l1.id);
    const crem = l1.complements.find((x: any) => x.id === c.opCremosinho.id);
    expect(crem.product.nome).toBe("Cremosinho");
    expect(crem.product.category).toBeDefined();
  });

  it("listagem do painel", async () => {
    const c = await cenario();
    const res = mockRes();
    await getAllOrders({ params: { tenantSlug: c.tenant.slug } } as any, res);
    expect(res.body).toHaveLength(1);
    expect(resumo(res.body[0])).toEqual(ESPERADO);
  });

  it("pedido por token de convidado", async () => {
    const c = await cenario();
    const res = mockRes();
    await getGuestOrderByToken({ query: { token: c.guestToken } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(resumo(res.body)).toEqual(ESPERADO);
  });

  it("'meus pedidos' do cliente logado", async () => {
    const c = await cenario(true);
    const res = mockRes();
    await getAllOrdersByUserAndTenant(
      { params: { tenantSlug: c.tenant.slug }, user: { id: c.dono!.id } } as any,
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(resumo(res.body[0])).toEqual(ESPERADO);
  });

  it("o order_updated do socket leva as opções com quantidade", async () => {
    const c = await cenario();
    const emitidos: { sala: string; evento: string; payload: any }[] = [];
    const io = {
      to: (sala: string) => ({
        emit: (evento: string, payload: any) => emitidos.push({ sala, evento, payload }),
      }),
    };
    const res = mockRes();
    await updateOrderStatus(
      {
        params: { tenantSlug: c.tenant.slug, orderId: String(c.ordem.id) },
        body: { status: "preparing" },
        app: { get: () => io },
      } as any,
      res
    );
    expect(res.statusCode).toBe(200);
    const evento = emitidos.find((e) => e.evento === "order_updated");
    expect(evento).toBeDefined();
    expect(evento!.sala).toBe(`tenant-${c.tenant.id}`);
    expect(resumo(evento!.payload)).toEqual(ESPERADO);
  });
});
