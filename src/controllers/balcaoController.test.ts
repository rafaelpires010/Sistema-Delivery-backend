import net from "net";
import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { listarVendas, registrarVenda } from "./balcaoController";
import { getAllOrders } from "./orderController";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  res.send = () => res;
  return res;
}

const SLUG = "test-balcao";

/**
 * Hamburguer (R$ 28,90) com ficha de 1 pao + 150 g de blend.
 * Bacon extra (R$ 6,00) e um Product que e opcao, com ficha de 30 g.
 */
async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG }, update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  // Ordem importa: Order_Product aponta para Order, e Order para Product.
  // Apagar de fora para dentro e o que a FK permite.
  await prismaTest.order_Product.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.order_Status.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.impressoraDaLoja.deleteMany({ where: { tenantId: tenant.id } });
  // O cliente sem cadastro (nome do balcao) tambem aponta para Order.
  await prismaTest.order_User.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.order.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.complement.deleteMany({
    where: { complements: { id_tenant: tenant.id } },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.formasPagamento.deleteMany({ where: { tenantId: tenant.id } });

  const categoria = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Lanches" },
  });

  const dinheiro = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Dinheiro", tipo: "dinheiro", aceitaTroco: true, ativo: true },
  });
  const inativa = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Vale", tipo: "outro", aceitaTroco: false, ativo: false },
  });

  const pao = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Pão", unidadeBase: "un" },
  });
  const blend = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Blend", unidadeBase: "g" },
  });
  const baconInsumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Bacon", unidadeBase: "g" },
  });
  const lote = (insumoId: number, qtd: string) =>
    prismaTest.stockLote.create({
      data: {
        tenantId: tenant.id, insumoId,
        quantidade: new Prisma.Decimal(qtd),
        custoUnitario: new Prisma.Decimal("0.05"),
        semOrigem: false,
      },
    });
  await lote(pao.id, "100");
  await lote(blend.id, "10000");
  await lote(baconInsumo.id, "5000");
  await prismaTest.stock.createMany({
    data: [
      { tenantId: tenant.id, insumoId: pao.id, quantidade: new Prisma.Decimal(100) },
      { tenantId: tenant.id, insumoId: blend.id, quantidade: new Prisma.Decimal(10000) },
      { tenantId: tenant.id, insumoId: baconInsumo.id, quantidade: new Prisma.Decimal(5000) },
    ],
  });

  const hamburguer = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Hamburguer", preco: 28.9 },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id, productId: hamburguer.id,
      itens: {
        create: [
          { insumoId: pao.id, quantidade: new Prisma.Decimal(1) },
          { insumoId: blend.id, quantidade: new Prisma.Decimal(150) },
        ],
      },
    },
  });

  const baconProduto = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id, id_category: categoria.id,
      nome: "Bacon extra", preco: 6, isComplement: true,
    },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id, productId: baconProduto.id,
      itens: { create: [{ insumoId: baconInsumo.id, quantidade: new Prisma.Decimal(30) }] },
    },
  });
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id, nome: "Adicionais", min_escolha: 0, max_escolha: 3,
      products: { connect: { id: hamburguer.id } },
    },
  });
  const opcaoBacon = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: baconProduto.id },
  });

  const desativado = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id, id_category: categoria.id,
      nome: "Fora de linha", preco: 10, ativo: false,
    },
  });

  return {
    tenant, dinheiro, inativa, hamburguer, opcaoBacon, desativado,
    pao, blend, baconInsumo,
  };
}

async function vender(slug: string, body: any) {
  const res = mockRes();
  await registrarVenda({ params: { tenantSlug: slug }, body } as any, res);
  return res;
}

const saldo = async (insumoId: number) =>
  (await prismaTest.stock.findUniqueOrThrow({ where: { insumoId } })).quantidade.toString();

describe("venda de balcão", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("registra a venda, baixa o estoque e fecha concluída", async () => {
    const { tenant, dinheiro, hamburguer, pao, blend } = await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 2 }],
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.total).toBe("57.80");

    const ordem = await prismaTest.order.findFirstOrThrow({
      where: { id_tenant: tenant.id },
      include: { products: true },
    });
    expect(ordem.origem).toBe("BALCAO");
    // Nasce concluída: nada a arrastar numa esteira depois que o cliente foi
    // embora — e é um dos status que o financeiro conta como receita.
    expect(ordem.status).toBe("pickup_completed");
    expect(ordem.is_retirada).toBe(true);
    expect(ordem.preco).toBeCloseTo(57.8, 2);
    expect(ordem.products).toHaveLength(1);

    expect(await saldo(pao.id)).toBe("98");
    expect(await saldo(blend.id)).toBe("9700");
  });

  /**
   * Uma termica de mentira: escuta numa porta livre e entrega o que recebeu
   * quando a conexao fecha. Esperar o FIM da conexao e o que torna o teste
   * confiavel — o `write` do servidor volta antes de o byte chegar aqui.
   */
  async function impressoraDeMentira() {
    let entregar: (b: Buffer) => void;
    const bytes = new Promise<Buffer>((r) => {
      entregar = r;
    });
    const servidor = net.createServer((socket) => {
      const pedacos: Buffer[] = [];
      socket.on("data", (d) => pedacos.push(d));
      socket.on("end", () => entregar(Buffer.concat(pedacos)));
    });
    await new Promise<void>((pronto) => servidor.listen(0, "127.0.0.1", pronto));
    return { servidor, porta: (servidor.address() as net.AddressInfo).port, bytes };
  }

  it("A VENDA SAI NA IMPRESSORA DA COZINHA, mandada pelo servidor", async () => {
    const { tenant, dinheiro, hamburguer, opcaoBacon } = await cenario();

    // Impressora de mentira falando ESC/POS, como uma termica de verdade na
    // porta 9100. E o unico jeito de provar que os bytes saem daqui.
    const { servidor, porta, bytes } = await impressoraDeMentira();

    try {
      await prismaTest.impressoraDaLoja.create({
        data: { tenantId: tenant.id, modo: "REDE", host: "127.0.0.1", porta, colunas: 32 },
      });

      const res = await vender(tenant.slug, {
        formaPagamentoId: dinheiro.id,
        itens: [{ productId: hamburguer.id, quantidade: 2, complementIds: [opcaoBacon.id] }],
        cliente: "Joao",
        recebido: "100",
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.impressao).toEqual({ ok: true });

      const papel = await bytes;
      const nota = papel.toString("ascii");
      expect(nota).toContain("VENDA NO BALCAO");
      expect(nota).toContain("Joao");
      expect(nota).toContain("2x Hamburguer");
      expect(nota).toContain("Bacon extra");
      // O troco vem calculado: 100 - 69,80.
      expect(nota).toContain("R$ 30,20");
      // Corta o papel no fim, com o comando que toda térmica entende.
      expect([...papel.subarray(-3)]).toEqual([0x1d, 0x56, 0x00]);
    } finally {
      await new Promise<void>((pronto) => servidor.close(() => pronto()));
    }
  });

  it("DUAS VIAS saem como duas notas, cada uma com seu corte", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    const { servidor, porta, bytes } = await impressoraDeMentira();

    try {
      await prismaTest.impressoraDaLoja.create({
        data: { tenantId: tenant.id, modo: "REDE", host: "127.0.0.1", porta, vias: 2 },
      });
      await vender(tenant.slug, {
        formaPagamentoId: dinheiro.id,
        itens: [{ productId: hamburguer.id, quantidade: 1 }],
      });

      const texto = (await bytes).toString("ascii");
      expect(texto.split("VENDA NO BALCAO").length - 1).toBe(2);
    } finally {
      await new Promise<void>((pronto) => servidor.close(() => pronto()));
    }
  });

  it("IMPRESSORA FORA DO AR NÃO DERRUBA A VENDA", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    // Impressora em rede apontando para um endereço que não existe: o envio
    // falha, e a venda precisa continuar gravada do mesmo jeito.
    await prismaTest.impressoraDaLoja.create({
      data: { tenantId: tenant.id, modo: "REDE", host: "127.0.0.1", porta: 9, ativa: true },
    });

    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.impressao.ok).toBe(false);
    expect(res.body.impressao.erro).toBeTruthy();
    const ordem = await prismaTest.order.findFirstOrThrow({ where: { id_tenant: tenant.id } });
    expect(ordem.status).toBe("pickup_completed");
  });

  it("sem impressora cadastrada, a venda avisa — e não finge que imprimiu", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.impressao).toEqual({
      ok: false,
      erro: "Nenhuma impressora ativa cadastrada.",
      semImpressora: true,
    });
  });

  it("o nome do cliente vai para order_user, de onde a nota do delivery lê", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
      cliente: "  Joao  da  esquina ",
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.cliente).toBe("Joao da esquina");

    const ordem = await prismaTest.order.findFirstOrThrow({
      where: { id_tenant: tenant.id },
      include: { order_user: true },
    });
    expect(ordem.order_user?.nome).toBe("Joao da esquina");
  });

  it("sem nome, nenhum cliente de mentira é criado", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
    });
    const ordem = await prismaTest.order.findFirstOrThrow({
      where: { id_tenant: tenant.id },
      include: { order_user: true },
    });
    expect(ordem.order_user).toBeNull();
  });

  it("A RESPOSTA TRAZ A NOTA: itens, opções e preços como foram gravados", async () => {
    const { tenant, dinheiro, hamburguer, opcaoBacon } = await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 2, complementIds: [opcaoBacon.id] }],
      observacao: "sem cebola",
    });

    expect(res.body.itens).toHaveLength(1);
    const linha = res.body.itens[0];
    expect(linha.nome).toBe("Hamburguer");
    expect(linha.quantidade).toBe(2);
    // O preço do PRODUTO, sem as opções: a nota soma o adicional na linha
    // dele, como a do delivery faz.
    expect(linha.preco).toBe("28.90");
    // 1 bacon por hamburguer, 2 hamburgueres: a nota tem de dizer 2.
    expect(linha.opcoes).toEqual([{ nome: "Bacon extra", quantidade: 2, preco: "6.00" }]);
    expect(res.body.observacao).toBe("sem cebola");
  });

  it("O PREÇO É RELIDO DO BANCO, não aceito do tablet", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
      // O corpo tenta ditar o total; o servidor ignora.
      total: "0.01",
      preco: "0.01",
    });
    expect(res.body.total).toBe("28.90");
  });

  it("as opções entram no preço E no consumo de estoque", async () => {
    const { tenant, dinheiro, hamburguer, opcaoBacon, baconInsumo } = await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 2, complementIds: [opcaoBacon.id] }],
    });

    // (28,90 + 6,00) x 2
    expect(res.body.total).toBe("69.80");
    // 2 bacons de 30 g: o adicional é consumido tantas vezes quanto o item.
    expect(await saldo(baconInsumo.id)).toBe("4940");
  });

  it("calcula o troco e guarda o que o cliente entregou", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
      recebido: "50",
    });

    expect(res.body.troco).toBe("21.10");
    const ordem = await prismaTest.order.findFirstOrThrow({ where: { id_tenant: tenant.id } });
    expect(ordem.troco).toBeCloseTo(50, 2);
  });

  it("sem dinheiro em mãos o troco é null, não zero", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
    });
    expect(res.body.troco).toBeNull();
  });

  describe("recusas", () => {
    it("recebido menor que o total é recusado, e nada é gravado", async () => {
      const { tenant, dinheiro, hamburguer, pao } = await cenario();
      const res = await vender(tenant.slug, {
        formaPagamentoId: dinheiro.id,
        itens: [{ productId: hamburguer.id, quantidade: 1 }],
        recebido: "10",
      });
      expect(res.statusCode).toBe(400);
      expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(0);
      expect(await saldo(pao.id)).toBe("100");
    });

    it("forma de pagamento inativa é recusada", async () => {
      const { tenant, inativa, hamburguer } = await cenario();
      const res = await vender(tenant.slug, {
        formaPagamentoId: inativa.id,
        itens: [{ productId: hamburguer.id, quantidade: 1 }],
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/forma de pagamento/i);
    });

    it("PRODUTO DESATIVADO não se vende, e a mensagem diz qual", async () => {
      const { tenant, dinheiro, desativado } = await cenario();
      const res = await vender(tenant.slug, {
        formaPagamentoId: dinheiro.id,
        itens: [{ productId: desativado.id, quantidade: 1 }],
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/Fora de linha/);
    });

    it("produto de outro estabelecimento é recusado", async () => {
      const a = await cenario();
      const outra = await prismaTest.tenant.upsert({
        where: { slug: "test-balcao-b" }, update: {},
        create: { slug: "test-balcao-b", nome: "O", main_color: "#000", OnClose: false },
      });
      const cat = await prismaTest.category.create({
        data: { id_tenant: outra.id, nome: "X" },
      });
      const alheio = await prismaTest.product.create({
        data: { id_tenant: outra.id, id_category: cat.id, nome: "Alheio", preco: 5 },
      });

      const res = await vender(a.tenant.slug, {
        formaPagamentoId: a.dinheiro.id,
        itens: [{ productId: alheio.id, quantidade: 1 }],
      });
      expect(res.statusCode).toBe(400);
      expect(await prismaTest.order.count({ where: { id_tenant: a.tenant.id } })).toBe(0);
    });

    it("400 com a mensagem da leitura", async () => {
      const { tenant, dinheiro } = await cenario();
      const res = await vender(tenant.slug, { formaPagamentoId: dinheiro.id, itens: [] });
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/pelo menos um item/i);
    });

    it("404 em estabelecimento que não existe", async () => {
      const res = await vender("nao-existe", { formaPagamentoId: 1, itens: [] });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("fora da esteira", () => {
    it("A VENDA DE BALCÃO NÃO APARECE NA TELA DE PEDIDOS", async () => {
      const { tenant, dinheiro, hamburguer } = await cenario();
      await vender(tenant.slug, {
        formaPagamentoId: dinheiro.id,
        itens: [{ productId: hamburguer.id, quantidade: 1 }],
      });

      const res = mockRes();
      await getAllOrders({ params: { tenantSlug: tenant.slug } } as any, res);
      expect(res.body).toEqual([]);
    });

    it("mas o pedido de delivery continua aparecendo", async () => {
      const { tenant, dinheiro, hamburguer } = await cenario();
      await prismaTest.order.create({
        data: {
          id_tenant: tenant.id, formaPagamentoId: dinheiro.id, troco: 0,
          shippingPrice: 0, subtotal: 10, preco: 10, status: "received",
          origem: "DELIVERY", tempo_estimado: 30,
        },
      });
      await vender(tenant.slug, {
        formaPagamentoId: dinheiro.id,
        itens: [{ productId: hamburguer.id, quantidade: 1 }],
      });

      const res = mockRes();
      await getAllOrders({ params: { tenantSlug: tenant.slug } } as any, res);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].origem).toBe("DELIVERY");
    });
  });
});

describe("vendas do dia", () => {
  beforeEach(async () => { await limparEstoque(); });

  async function listar(slug: string, query: any = {}) {
    const res = mockRes();
    await listarVendas({ params: { tenantSlug: slug }, query } as any, res);
    return res;
  }

  it("a lista do dia traz cliente e opções — reimpressão sai igual à primeira via", async () => {
    const { tenant, dinheiro, hamburguer, opcaoBacon } = await cenario();
    await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1, complementIds: [opcaoBacon.id] }],
      cliente: "Maria",
    });

    const res = await listar(tenant.slug);
    expect(res.statusCode).toBe(200);
    expect(res.body.vendas[0].cliente).toBe("Maria");
    expect(res.body.vendas[0].itens[0].opcoes).toEqual([{ nome: "Bacon extra", quantidade: 1, preco: "6.00" }]);
  });

  it("lista as vendas de hoje com o total somado", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
    });
    await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 2 }],
    });

    const res = await listar(tenant.slug);
    expect(res.body.vendas).toHaveLength(2);
    expect(res.body.quantidade).toBe(2);
    expect(res.body.total).toBe("86.70");
    // A mais recente primeiro: é a que acabou de ser registrada e a que
    // alguém procuraria para conferir ou desfazer.
    expect(res.body.vendas[0].total).toBe("57.80");
    expect(res.body.vendas[0].formaPagamento).toBe("Dinheiro");
    expect(res.body.vendas[0].itens[0]).toEqual({
      nome: "Hamburguer", quantidade: 2, preco: "28.90", opcoes: [],
    });
  });

  it("VENDA CANCELADA aparece marcada e FORA do total", async () => {
    const { tenant, dinheiro, hamburguer } = await cenario();
    const uma = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: hamburguer.id, quantidade: 1 }],
    });
    await prismaTest.order.update({
      where: { id: uma.body.id }, data: { status: "cancelled" },
    });

    const res = await listar(tenant.slug);
    expect(res.body.vendas[0].cancelada).toBe(true);
    // Somá-la faria o fechamento do balcão discordar do caixa.
    expect(res.body.total).toBe("0.00");
    expect(res.body.quantidade).toBe(0);
  });

  it("não mistura o pedido de delivery", async () => {
    const { tenant, dinheiro } = await cenario();
    await prismaTest.order.create({
      data: {
        id_tenant: tenant.id, formaPagamentoId: dinheiro.id, troco: 0,
        shippingPrice: 0, subtotal: 10, preco: 10, status: "delivered",
        origem: "DELIVERY", tempo_estimado: 30,
      },
    });

    const res = await listar(tenant.slug);
    expect(res.body.vendas).toHaveLength(0);
  });

  it("não mostra venda de outro estabelecimento", async () => {
    const a = await cenario();
    const outra = await prismaTest.tenant.upsert({
      where: { slug: "test-balcao-b" }, update: {},
      create: { slug: "test-balcao-b", nome: "O", main_color: "#000", OnClose: false },
    });
    await vender(a.tenant.slug, {
      formaPagamentoId: a.dinheiro.id,
      itens: [{ productId: a.hamburguer.id, quantidade: 1 }],
    });

    const res = await listar(outra.slug);
    expect(res.body.vendas).toHaveLength(0);
  });

  it("dia sem venda devolve lista vazia e total zero", async () => {
    const { tenant } = await cenario();
    const res = await listar(tenant.slug, { dia: "2020-01-01" });
    expect(res.body.vendas).toEqual([]);
    expect(res.body.total).toBe("0.00");
  });
});
