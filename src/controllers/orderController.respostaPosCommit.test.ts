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

let ifoodLanca = false;
vi.mock("../services/ifood/notificarIfood", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/ifood/notificarIfood")>();
  return {
    ...real,
    notificarIfood: async (...args: any[]) => {
      if (ifoodLanca) throw new Error("banco instavel dentro do notificarIfood");
      return (real.notificarIfood as any)(...args);
    },
  };
});

type Emitido = { sala: string; evento: string; payload: any };

/** Um socket falso que guarda SALA, evento e payload — a sala e o isolamento entre lojas. */
function ioFalso(fetchSocketsLanca = false) {
  const emitidos: Emitido[] = [];
  const io = {
    in: () => ({
      fetchSockets: async () => {
        if (fetchSocketsLanca) throw new Error("adapter redis fora do ar");
        return [];
      },
    }),
    to: (sala: string) => ({
      emit: (evento: string, payload: any) => emitidos.push({ sala, evento, payload }),
    }),
  };
  return { io, emitidos };
}

/** `nome -> quantidade` das opcoes da primeira linha do payload. */
const opcoesDoPayload = (payload: any) =>
  Object.fromEntries(
    payload.products[0].complements.map((x: any) => [x.product.nome, x.quantidade])
  );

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
    ifoodLanca = false;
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
    const { io, emitidos } = ioFalso(true);
    const res = await pedir(c, io);

    expect(res.statusCode).toBe(201);
    expect(res.body.id).toBeTypeOf("number");
    // O DIAGNOSTICO (`fetchSockets`) NUNCA IMPEDE O ESSENCIAL: a tela da
    // cozinha tem de receber o pedido mesmo com o contador de sockets fora
    // do ar. Sem isto, o cliente recebe 201 e ninguem prepara o pedido.
    expect(emitidos).toHaveLength(1);
    expect(emitidos[0].evento).toBe("new_order");
    expect(emitidos[0].payload.id).toBe(res.body.id);
    expect(
      await prismaTest.order.count({ where: { id_tenant: c.tenant.id } })
    ).toBe(1);
  });

  it("new_order: vai para a sala DESTA loja e leva a comanda (itens e opcoes com quantidade)", async () => {
    const c = await montar();
    const { io, emitidos } = ioFalso();
    const res = await pedir(c, io);

    expect(emitidos).toHaveLength(1);
    // Sala errada seria o pedido de uma loja na cozinha de outra.
    expect(emitidos[0].sala).toBe(`tenant-${c.tenant.id}`);
    // Um payload so com o id mandaria a cozinha montar uma comanda vazia.
    expect(emitidos[0].payload.products).toHaveLength(1);
    expect(emitidos[0].payload.products[0].nome_produto).toBe("X-Tudo");
    expect(opcoesDoPayload(emitidos[0].payload)).toEqual({ Cremosinho: 2, Cheddar: 1 });
    expect(emitidos[0].payload.id).toBe(res.body.id);
  });

  it("updateOrderStatus: se a leitura das opcoes falhar, o order_updated sai mesmo assim", async () => {
    const c = await montar();
    const criado = await pedir(c);
    expect(criado.statusCode).toBe(201);

    lerFalha = true;
    const { io, emitidos } = ioFalso();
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
    expect(emitidos).toHaveLength(1);
    expect(emitidos[0].evento).toBe("order_updated");
    expect(emitidos[0].sala).toBe(`tenant-${c.tenant.id}`);
    expect(emitidos[0].payload.id).toBe(criado.body.id);
    // Com a leitura falhando o payload e o legado, mas a comanda esta la.
    expect(emitidos[0].payload.products[0].complements).toHaveLength(2);
  });

  it("updateOrderStatus: se o notificarIfood lancar depois do commit, responde 200 e o status ficou", async () => {
    const c = await montar();
    const criado = await pedir(c);
    ifoodLanca = true;

    const res = mockRes();
    await updateOrderStatus(
      {
        params: { tenantSlug: c.tenant.slug, orderId: String(criado.body.id) },
        body: { status: "preparing" },
        app: { get: () => null },
      } as any,
      res
    );

    // O operador nao pode ver erro por uma notificacao que falhou depois de a
    // mudanca ja ter acontecido: ele repetiria a acao.
    expect(res.statusCode).toBe(200);
    const salvo = await prismaTest.order.findUniqueOrThrow({ where: { id: criado.body.id } });
    expect(salvo.status).toBe("preparing");
  });
});
