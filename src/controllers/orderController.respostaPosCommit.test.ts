import { describe, it, expect, vi, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import { createOrder, updateOrderStatus } from "./orderController";

/**
 * A RESPOSTA DO createOrder E ENFEITE; O PEDIDO JA ESTA NO BANCO.
 *
 * As opcoes com quantidade sao lidas DEPOIS do commit. Se essa leitura
 * lancasse e o erro virasse 500, o cliente veria "erro", tentaria de novo e
 * criaria um segundo pedido com segunda baixa de estoque — sobre um pedido
 * que ja estava certo. Falha de leitura pos-commit nunca vira erro.
 */

let lerFalha = false;
vi.mock("../services/pedido/opcoesDoPedido", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/pedido/opcoesDoPedido")>();
  return {
    ...real,
    comQuantidadeNasOpcoes: async (...args: any[]) => {
      if (lerFalha) throw new Error("falha proposital na leitura pos-commit");
      return (real.comQuantidadeNasOpcoes as any)(...args);
    },
  };
});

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

let contador = 0;
async function montar() {
  contador++;
  const tenant = await prismaTest.tenant.create({
    data: { slug: `pos-commit-${Date.now()}-${contador}`, nome: "T", main_color: "#000", OnClose: false },
  });
  const cat = await prismaTest.category.create({ data: { id_tenant: tenant.id, nome: "C" } });
  const produto = (nome: string, preco: number, isComplement = false) =>
    prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: cat.id, nome, preco, isComplement },
    });
  const lanche = await produto("X-Tudo", 20);
  const cremosinho = await produto("Cremosinho", 2.5, true);
  const cheddar = await produto("Cheddar", 4, true);
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "Molhos",
      titulo: "Escolha",
      min_escolha: 0,
      max_escolha: 6,
      max_por_opcao: 3,
      products: { connect: { id: lanche.id } },
    },
  });
  const opCremosinho = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: cremosinho.id },
  });
  const opCheddar = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: cheddar.id },
  });
  const forma = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
  });
  return { tenant, lanche, opCremosinho, opCheddar, forma };
}

async function pedir(c: Awaited<ReturnType<typeof montar>>, io: any = null) {
  const res = mockRes();
  await createOrder(
    {
      params: { tenantSlug: c.tenant.slug },
      body: {
        paymentMethodId: c.forma.id,
        changeFor: 0,
        cupom: null,
        shippingValue: 0,
        tempo_estimado: 30,
        is_retirada: true,
        guestInfo: { nome: "A", email: "a@a.com", telefone: "1" },
        cart: [
          {
            product: {
              id: c.lanche.id,
              selectedComplements: [
                { id: c.opCremosinho.id, quantidade: 2 },
                { id: c.opCheddar.id, quantidade: 1 },
              ],
            },
            qt: 1,
          },
        ],
      },
      headers: {},
      app: { get: () => io },
    } as any,
    res
  );
  return res;
}

describe("createOrder: a leitura das opções depois do commit", () => {
  beforeEach(() => {
    lerFalha = false;
  });

  it("a resposta traz uma entrada por opção com a quantidade", async () => {
    const c = await montar();
    const res = await pedir(c);
    expect(res.statusCode).toBe(201);
    const porNome = res.body.products[0].complements
      .map((x: any) => ({ nome: x.product.nome, quantidade: x.quantidade, preco_unitario: x.preco_unitario }))
      .sort((a: any, b: any) => a.nome.localeCompare(b.nome));
    expect(porNome).toEqual([
      { nome: "Cheddar", quantidade: 1, preco_unitario: 4 },
      { nome: "Cremosinho", quantidade: 2, preco_unitario: 2.5 },
    ]);
  });

  it("se a leitura falhar, o pedido gravado responde 201 (e nao 500) e nao duplica", async () => {
    const c = await montar();
    lerFalha = true;
    const res = await pedir(c);

    expect(res.statusCode).toBe(201);
    expect(res.body.id).toBeTypeOf("number");
    expect(
      await prismaTest.order.count({ where: { id_tenant: c.tenant.id } })
    ).toBe(1);
    // Cai no dado legado que ja estava em maos: as opcoes continuam la.
    expect(res.body.products[0].complements).toHaveLength(2);
    // E e MESMO o dado legado: sem `quantidade`. Se a resposta viesse da
    // leitura nova, o campo estaria la.
    for (const comp of res.body.products[0].complements) {
      expect(comp.quantidade).toBeUndefined();
    }
  });

  it("se o socket falhar depois do commit (adapter fora do ar), responde 201 e nao duplica", async () => {
    const c = await montar();
    const emitidos: { evento: string; id: number }[] = [];
    const io = {
      in: () => ({
        fetchSockets: async () => {
          throw new Error("adapter redis fora do ar");
        },
      }),
      to: () => ({ emit: (e: string, p: any) => emitidos.push({ evento: e, id: p.id }) }),
    };
    const res = await pedir(c, io);

    expect(res.statusCode).toBe(201);
    expect(res.body.id).toBeTypeOf("number");
    // O DIAGNOSTICO (`fetchSockets`) NUNCA IMPEDE O ESSENCIAL: a tela da
    // cozinha tem de receber o pedido mesmo com o contador de sockets fora
    // do ar. Sem isto, o cliente recebe 201 e ninguem prepara o pedido.
    expect(emitidos).toEqual([{ evento: "new_order", id: res.body.id }]);
    expect(
      await prismaTest.order.count({ where: { id_tenant: c.tenant.id } })
    ).toBe(1);
  });

  it("updateOrderStatus: se a leitura das opcoes falhar, o order_updated sai mesmo assim", async () => {
    const c = await montar();
    const criado = await pedir(c);
    expect(criado.statusCode).toBe(201);

    lerFalha = true;
    const emitidos: { evento: string; id: number }[] = [];
    const io = {
      to: () => ({ emit: (e: string, p: any) => emitidos.push({ evento: e, id: p.id }) }),
    };
    const res = mockRes();
    await updateOrderStatus(
      {
        params: { tenantSlug: c.tenant.slug, orderId: String(criado.body.id) },
        body: { status: "preparing" },
        app: { get: () => io },
      } as any,
      res
    );

    expect(res.statusCode).toBe(200);
    expect(emitidos).toEqual([{ evento: "order_updated", id: criado.body.id }]);
  });
});
