import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { registrarVenda } from "./balcaoController";

/**
 * AS REGRAS DO LOJISTA VALEM TAMBEM NO BALCAO.
 *
 * O `createOrder` passou a chamar `validarEscolhas` na Task 6; o balcao nao
 * validava escolha nenhuma — e e o caminho que a loja real usa o dia inteiro.
 * Um grupo "escolha ate 2, ate 2 da mesma" deixava a venda de balcao levar 3,
 * 4, quantas o tablet mandasse: a mesma regra valendo num caminho e nao no
 * outro e pior que nao valer em nenhum, porque ninguem desconfia.
 *
 * Contagem: `max_escolha` conta UNIDADES SOMADAS, e o payload do balcao diz
 * "2x" REPETINDO O ID — por isso o controller agrupa antes de validar.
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
  res.send = () => res;
  return res;
}

const SLUG = "test-balcao-regras";

/**
 * Hamburguer (R$ 28,90, ficha de 1 pao + 150 g de blend) com um grupo
 * "escolha ate 2, ate 2 da mesma" — o grupo exato do bug relatado — e Bacon
 * extra (R$ 6,00, ficha de 30 g) como unica opcao.
 *
 * Mais um Combo com grupo OBRIGATORIO (min 1), que e o unico jeito de provar
 * que o minimo passou a existir no servidor do balcao.
 */
async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  // De fora para dentro, que e o que a FK permite.
  await prismaTest.order_Product.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.order_Status.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.order_User.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.impressoraDaLoja.deleteMany({ where: { tenantId: tenant.id } });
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
    data: {
      tenantId: tenant.id,
      nome: "Dinheiro",
      tipo: "dinheiro",
      aceitaTroco: true,
      ativo: true,
    },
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
        tenantId: tenant.id,
        insumoId,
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
      {
        tenantId: tenant.id,
        insumoId: baconInsumo.id,
        quantidade: new Prisma.Decimal(5000),
      },
    ],
  });

  const hamburguer = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Hamburguer",
      preco: 28.9,
    },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id,
      productId: hamburguer.id,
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
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Bacon extra",
      preco: 6,
      isComplement: true,
    },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id,
      productId: baconProduto.id,
      itens: { create: [{ insumoId: baconInsumo.id, quantidade: new Prisma.Decimal(30) }] },
    },
  });

  // "escolha ate 2, ate 2 da mesma". `titulo` e o nome que o cliente le.
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "Adicionais",
      titulo: "Monte do seu jeito",
      min_escolha: 0,
      max_escolha: 2,
      max_por_opcao: 2,
      products: { connect: { id: hamburguer.id } },
    },
  });
  const opcaoBacon = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: baconProduto.id },
  });

  // O grupo OBRIGATORIO, noutro produto: min 1.
  const combo = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Combo",
      preco: 35,
    },
  });
  const refri = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Refrigerante",
      preco: 8,
      isComplement: true,
    },
  });
  const grupoBebida = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "Bebida",
      titulo: "Escolha a bebida",
      min_escolha: 1,
      max_escolha: 1,
      products: { connect: { id: combo.id } },
    },
  });
  const opcaoRefri = await prismaTest.complement.create({
    data: { complementsId: grupoBebida.id, productId: refri.id, precoNoGrupo: 0 },
  });

  return {
    tenant,
    dinheiro,
    hamburguer,
    opcaoBacon,
    combo,
    opcaoRefri,
    pao,
    blend,
    baconInsumo,
  };
}

async function vender(slug: string, body: any) {
  const res = mockRes();
  await registrarVenda({ params: { tenantSlug: slug }, body } as any, res);
  return res;
}

const saldo = async (insumoId: number) =>
  (await prismaTest.stock.findUniqueOrThrow({ where: { insumoId } })).quantidade.toString();

describe("as regras de escolha valem na venda de balcao", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("recusa venda de balcao que fura o maximo do grupo", async () => {
    const { tenant, dinheiro, hamburguer, opcaoBacon } = await cenario();
    const antes = await prismaTest.order.count({ where: { id_tenant: tenant.id } });

    // O balcao diz "3x" REPETINDO o id — e o grupo permite 2.
    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [
        {
          productId: hamburguer.id,
          quantidade: 1,
          complementIds: [opcaoBacon.id, opcaoBacon.id, opcaoBacon.id],
        },
      ],
    });

    expect(res.statusCode).toBe(400);
    // Recusa ANTES de gravar: uma venda recusada que deixa pedido no banco
    // entra no fechamento do caixa como receita que ninguem recebeu.
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      antes
    );
  });

  it("a mensagem nomeia o grupo", async () => {
    const { tenant, dinheiro, hamburguer, opcaoBacon } = await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [
        {
          productId: hamburguer.id,
          quantidade: 1,
          complementIds: [opcaoBacon.id, opcaoBacon.id, opcaoBacon.id],
        },
      ],
    });

    expect(res.statusCode).toBe(400);
    // `titulo` e o que aparece no cardapio e no tablet do balcao; sem ele
    // quem esta no caixa leria "complemento 37" com o cliente na frente.
    expect(String(res.body.error)).toContain("Monte do seu jeito");
  });

  it("recusa quando o minimo do grupo nao e cumprido", async () => {
    const { tenant, dinheiro, combo } = await cenario();
    const antes = await prismaTest.order.count({ where: { id_tenant: tenant.id } });

    // Sem opcao nenhuma: a forma mais facil de burlar um grupo obrigatorio e
    // simplesmente nao mandar nada, entao a validacao roda com a lista vazia.
    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [{ productId: combo.id, quantidade: 1 }],
    });

    expect(res.statusCode).toBe(400);
    expect(String(res.body.error)).toContain("Escolha a bebida");
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      antes
    );
  });

  /**
   * O TESTE QUE MAIS IMPORTA DESTE ARQUIVO.
   *
   * A venda comum do balcao — a que a loja real faz o dia inteiro — tem de
   * continuar passando com O MESMO TOTAL e O MESMO ESTOQUE de antes desta
   * tarefa. Afirmar so o 201 deixaria passar uma regressao de centavos ou de
   * baixa de insumo, que e dinheiro no caixa e lanche que nao sai.
   */
  it("venda dentro das regras continua passando", async () => {
    const { tenant, dinheiro, hamburguer, opcaoBacon, pao, blend, baconInsumo } =
      await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: dinheiro.id,
      itens: [
        { productId: hamburguer.id, quantidade: 2, complementIds: [opcaoBacon.id] },
      ],
      recebido: "100",
    });

    expect(res.statusCode).toBe(201);
    // (28,90 + 6,00) x 2
    expect(res.body.total).toBe("69.80");
    expect(res.body.troco).toBe("30.20");

    const ordem = await prismaTest.order.findFirstOrThrow({
      where: { id_tenant: tenant.id },
      include: { products: true },
    });
    expect(ordem.status).toBe("pickup_completed");
    expect(ordem.origem).toBe("BALCAO");
    expect(ordem.preco).toBeCloseTo(69.8, 2);
    expect(ordem.products).toHaveLength(1);
    expect(ordem.products[0].quantidade).toBe(2);

    // ESTOQUE: 2 paes, 300 g de blend, 60 g de bacon (2 lanches x 1 bacon).
    const movimentos = await prismaTest.stockMovement.findMany({
      where: { orderId: ordem.id },
      orderBy: { insumoId: "asc" },
    });
    expect(movimentos).toHaveLength(3);
    const porInsumo = new Map(
      movimentos.map((m) => [m.insumoId, m.quantidade.toString()])
    );
    expect(porInsumo.get(pao.id)).toBe("-2");
    expect(porInsumo.get(blend.id)).toBe("-300");
    expect(porInsumo.get(baconInsumo.id)).toBe("-60");

    expect(await saldo(pao.id)).toBe("98");
    expect(await saldo(blend.id)).toBe("9700");
    expect(await saldo(baconInsumo.id)).toBe("4940");
  });
});
