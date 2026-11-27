import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import {
  custoDaFichaDoProduto,
  custoDosProdutos,
} from "./custoDeProdutoController";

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
  res.send = () => res;
  return res;
}

const SLUG = "test-custo-produto";

/**
 * O mesmo cenário do Plano de Produção, de propósito: as duas telas têm de
 * chegar ao MESMO custo para o mesmo hambúrguer.
 *
 *   Blend (un, PRODUZIDO) = 90 g patinho + 30 g costela, rendimento 1
 *   Hamburguer (R$ 36,90) = 1 blend + 20 g cheddar
 *
 * patinho 0,04/g · costela 0,02/g · cheddar 0,05/g
 *   blend      = 90 x 0,04 + 30 x 0,02 = 4,20
 *   hamburguer = 4,20 + 20 x 0,05      = 5,20
 */
async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });

  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  const categoria = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Lanches" },
  });

  const insumo = (nome: string, unidade: string, tipo?: "PRODUZIDO") =>
    prismaTest.insumo.create({
      data: {
        tenantId: tenant.id,
        nome,
        unidadeBase: unidade,
        ...(tipo ? { tipo } : {}),
      },
    });

  const patinho = await insumo("Patinho", "g");
  const costela = await insumo("Costela", "g");
  const cheddar = await insumo("Cheddar", "g");
  const blend = await insumo("Blend", "un", "PRODUZIDO");

  const lote = (insumoId: number, qtd: string, custo: string) =>
    prismaTest.stockLote.create({
      data: {
        tenantId: tenant.id,
        insumoId,
        quantidade: new Prisma.Decimal(qtd),
        custoUnitario: new Prisma.Decimal(custo),
        semOrigem: false,
      },
    });
  await lote(patinho.id, "10000", "0.04");
  await lote(costela.id, "10000", "0.02");
  await lote(cheddar.id, "5000", "0.05");

  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id,
      insumoId: blend.id,
      rendimento: new Prisma.Decimal(1),
      itens: {
        create: [
          { insumoId: patinho.id, quantidade: new Prisma.Decimal(90) },
          { insumoId: costela.id, quantidade: new Prisma.Decimal(30) },
        ],
      },
    },
  });

  const produto = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Hamburguer",
      preco: 36.9,
    },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id,
      productId: produto.id,
      itens: {
        create: [
          { insumoId: blend.id, quantidade: new Prisma.Decimal(1) },
          { insumoId: cheddar.id, quantidade: new Prisma.Decimal(20) },
        ],
      },
    },
  });

  return { tenant, categoria, produto, patinho, cheddar, blend };
}

const req = (slug = SLUG) => ({ params: { tenantSlug: slug } }) as any;

async function chamar(slug = SLUG) {
  const res = mockRes();
  await custoDosProdutos(req(slug), res);
  return res;
}

/** A linha de um produto pelo nome, que é como a tela a encontra. */
const linhaDe = (res: any, nome: string) =>
  res.body.produtos.find((p: any) => p.nome === nome);

describe("custo dos produtos", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("custeia o produto descendo pela receita do insumo produzido", async () => {
    await cenario();
    const res = await chamar();

    expect(res.statusCode).toBe(200);
    const linha = linhaDe(res, "Hamburguer");
    expect(linha.custoUnitario).toBe("5.2");
    expect(linha.semFicha).toBe(false);
    expect(linha.custoIncompleto).toBe(false);
  });

  it("calcula a margem sobre o preço de venda", async () => {
    await cenario();
    const linha = linhaDe(await chamar(), "Hamburguer");

    expect(linha.precoVenda).toBe("36.9");
    expect(linha.lucroUnitario).toBe("31.7");
    // 31,70 / 36,90 = 85,9%
    expect(linha.margemPercentual).toBe("85.9");
  });

  /**
   * O ponto da feature: o custo acompanha o cadastro de preço. Uma compra
   * mais cara tem de aparecer no produto sem ninguém reabrir receita nenhuma.
   */
  it("muda sozinho quando chega uma compra mais cara", async () => {
    const { tenant, cheddar } = await cenario();
    expect(linhaDe(await chamar(), "Hamburguer").custoUnitario).toBe("5.2");

    // Mesma quantidade ao dobro do preço: a média vai de 0,05 para 0,075.
    await prismaTest.stockLote.create({
      data: {
        tenantId: tenant.id,
        insumoId: cheddar.id,
        quantidade: new Prisma.Decimal("5000"),
        custoUnitario: new Prisma.Decimal("0.10"),
        semOrigem: false,
      },
    });

    // 4,20 + 20 x 0,075 = 5,70
    expect(linhaDe(await chamar(), "Hamburguer").custoUnitario).toBe("5.7");
  });

  it("produto sem receita fica sem custo, e não com custo zero", async () => {
    const { tenant, categoria } = await cenario();
    await prismaTest.product.create({
      data: {
        id_tenant: tenant.id,
        id_category: categoria.id,
        nome: "Agua",
        preco: 5,
      },
    });

    const linha = linhaDe(await chamar(), "Agua");
    expect(linha.semFicha).toBe(true);
    expect(linha.custoUnitario).toBeNull();
    expect(linha.margemPercentual).toBeNull();
  });

  /**
   * CUSTO DESCONHECIDO NÃO É ZERO. Com um insumo sem preço o número exibido é
   * um piso, e a tela precisa saber disso — somar zero faria o hambúrguer
   * parecer mais barato do que é.
   */
  it("marca o custo como incompleto e nomeia o insumo sem preço", async () => {
    const { tenant, produto } = await cenario();
    const bacon = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Bacon", unidadeBase: "g" },
    });
    const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
      where: { productId: produto.id },
    });
    await prismaTest.fichaTecnicaItem.create({
      data: {
        fichaId: ficha.id,
        insumoId: bacon.id,
        quantidade: new Prisma.Decimal(30),
      },
    });

    const linha = linhaDe(await chamar(), "Hamburguer");
    expect(linha.custoIncompleto).toBe(true);
    expect(linha.insumosSemPreco).toEqual([{ id: bacon.id, nome: "Bacon" }]);
    // O custo continua o dos insumos conhecidos: o desconhecido não entrou
    // como zero nem derrubou a linha inteira.
    expect(linha.custoUnitario).toBe("5.2");
  });

  /**
   * Com NENHUM insumo precificado a soma daria zero, e "a partir de R$ 0,00"
   * seria pior do que não responder: anuncia margem total num produto que
   * ninguém sabe quanto custa.
   */
  it("receita sem nenhum preço fica sem custo, e não com custo zero", async () => {
    const { tenant, categoria } = await cenario();
    const papel = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Papel", unidadeBase: "un" },
    });
    const p = await prismaTest.product.create({
      data: {
        id_tenant: tenant.id,
        id_category: categoria.id,
        nome: "Embalagem",
        preco: 2,
      },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: tenant.id,
        productId: p.id,
        itens: {
          create: [{ insumoId: papel.id, quantidade: new Prisma.Decimal(1) }],
        },
      },
    });

    const linha = linhaDe(await chamar(), "Embalagem");
    expect(linha.semFicha).toBe(false);
    expect(linha.custoUnitario).toBeNull();
    expect(linha.margemPercentual).toBeNull();
    // Continua dizendo QUEM falta: é o que leva o lojista ao conserto.
    expect(linha.insumosSemPreco).toEqual([{ id: papel.id, nome: "Papel" }]);
  });

  it("diz COMPRA quando todo o custo vem de lote", async () => {
    await cenario();
    expect(linhaDe(await chamar(), "Hamburguer").origem).toBe("COMPRA");
  });

  /**
   * Uma margem apoiada em parte num palpite não é da mesma natureza de uma
   * apoiada em notas, e a diferença tem de chegar à tela.
   */
  it("diz MISTO quando um dos insumos só tem preço informado", async () => {
    const { tenant, produto } = await cenario();
    const alface = await prismaTest.insumo.create({
      data: {
        tenantId: tenant.id,
        nome: "Alface",
        unidadeBase: "g",
        custoInformado: new Prisma.Decimal("0.01"),
      },
    });
    const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
      where: { productId: produto.id },
    });
    await prismaTest.fichaTecnicaItem.create({
      data: {
        fichaId: ficha.id,
        insumoId: alface.id,
        quantidade: new Prisma.Decimal(10),
      },
    });

    const linha = linhaDe(await chamar(), "Hamburguer");
    expect(linha.origem).toBe("MISTO");
    expect(linha.custoIncompleto).toBe(false);
    expect(linha.custoUnitario).toBe("5.3");
  });

  it("diz INFORMADO quando nenhum insumo tem compra registrada", async () => {
    const { tenant, categoria } = await cenario();
    const molho = await prismaTest.insumo.create({
      data: {
        tenantId: tenant.id,
        nome: "Molho",
        unidadeBase: "g",
        custoInformado: new Prisma.Decimal("0.02"),
      },
    });
    const p = await prismaTest.product.create({
      data: {
        id_tenant: tenant.id,
        id_category: categoria.id,
        nome: "Porcao de molho",
        preco: 4,
      },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: tenant.id,
        productId: p.id,
        itens: {
          create: [{ insumoId: molho.id, quantidade: new Prisma.Decimal(50) }],
        },
      },
    });

    const linha = linhaDe(await chamar(), "Porcao de molho");
    expect(linha.origem).toBe("INFORMADO");
    expect(linha.custoUnitario).toBe("1");
  });

  /**
   * Item que só existe como opção dentro de outro produto: 0% ou -100% de
   * margem seriam respostas inventadas para uma pergunta que não faz sentido.
   */
  it("produto de preço zero tem custo mas não tem margem", async () => {
    const { tenant, categoria, cheddar } = await cenario();
    const p = await prismaTest.product.create({
      data: {
        id_tenant: tenant.id,
        id_category: categoria.id,
        nome: "Extra queijo",
        preco: 0,
      },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: tenant.id,
        productId: p.id,
        itens: {
          create: [{ insumoId: cheddar.id, quantidade: new Prisma.Decimal(20) }],
        },
      },
    });

    const linha = linhaDe(await chamar(), "Extra queijo");
    expect(linha.custoUnitario).toBe("1");
    expect(linha.margemPercentual).toBeNull();
    expect(linha.lucroUnitario).toBeNull();
  });

  it("não devolve produto de outra loja", async () => {
    await cenario();
    const outra = await prismaTest.tenant.upsert({
      where: { slug: "test-custo-outra" },
      update: {},
      create: {
        slug: "test-custo-outra",
        nome: "O",
        main_color: "#000",
        OnClose: false,
      },
    });
    await prismaTest.product.deleteMany({ where: { id_tenant: outra.id } });
    const cat = await prismaTest.category.create({
      data: { id_tenant: outra.id, nome: "X" },
    });
    await prismaTest.product.create({
      data: {
        id_tenant: outra.id,
        id_category: cat.id,
        nome: "De outra loja",
        preco: 1,
      },
    });

    const res = await chamar();
    expect(res.body.produtos.some((p: any) => p.nome === "De outra loja")).toBe(
      false
    );
    expect(linhaDe(res, "Hamburguer")).toBeDefined();
  });

  it("loja inexistente responde 404", async () => {
    const res = await chamar("nao-existe-essa-loja");
    expect(res.statusCode).toBe(404);
  });
});

describe("custo de cada linha da ficha", () => {
  beforeEach(async () => { await limparEstoque(); });

  async function daFicha(productId: number, slug = SLUG) {
    const res = mockRes();
    await custoDaFichaDoProduto(
      { params: { tenantSlug: slug, productId: String(productId) } } as any,
      res
    );
    return res;
  }

  it("devolve uma linha por item da receita, com o custo de cada", async () => {
    const { produto } = await cenario();
    const res = await daFicha(produto.id);

    expect(res.body.itens).toHaveLength(2);
    const blend = res.body.itens.find((i: any) => i.produzido);
    const cheddar = res.body.itens.find((i: any) => !i.produzido);
    // 1 blend = 90 x 0,04 + 30 x 0,02 = 4,20
    expect(blend.custo).toBe("4.2");
    // 20 g de cheddar x 0,05 = 1,00
    expect(cheddar.custo).toBe("1");
  });

  it("A SOMA DAS LINHAS FECHA COM O CUSTO DO PRODUTO", async () => {
    // As duas telas mostram os dois numeros ao mesmo tempo: discordarem e
    // o defeito que esta rota existe para nao ter.
    const { produto } = await cenario();
    const detalhe = await daFicha(produto.id);
    const lista = await chamar();

    expect(detalhe.body.total).toBe("5.2");
    expect(linhaDe(lista, "Hamburguer").custoUnitario).toBe("5.2");
  });

  it("diz a quantidade da linha como ela esta na ficha", async () => {
    const { produto, blend, cheddar } = await cenario();
    const res = await daFicha(produto.id);
    const porId = new Map<number, string>(
      res.body.itens.map((i: any) => [i.insumoId, i.quantidade])
    );
    expect(porId.get(blend.id)).toBe("1");
    expect(porId.get(cheddar.id)).toBe("20");
  });

  it("INSUMO SEM PRECO deixa a linha em null, nao em zero", async () => {
    const { produto, cheddar } = await cenario();
    // Zera os lotes do cheddar: ele passa a nao ter preco nenhum.
    await prismaTest.stockLote.deleteMany({ where: { insumoId: cheddar.id } });

    const res = await daFicha(produto.id);
    const linha = res.body.itens.find((i: any) => i.insumoId === cheddar.id);
    expect(linha.custo).toBeNull();
    expect(linha.semPreco.map((x: any) => x.nome)).toEqual(["Cheddar"]);
    // O total continua aparecendo, como PISO.
    expect(res.body.total).toBe("4.2");
    expect(res.body.totalIncompleto).toBe(true);
  });

  it("linha produzida com ingrediente sem preco e um PISO declarado", async () => {
    const { produto, patinho, blend } = await cenario();
    await prismaTest.stockLote.deleteMany({ where: { insumoId: patinho.id } });

    const res = await daFicha(produto.id);
    const linha = res.body.itens.find((i: any) => i.insumoId === blend.id);
    // So a costela entra: 30 x 0,02 = 0,60.
    expect(linha.custo).toBe("0.6");
    expect(linha.incompleto).toBe(true);
    expect(linha.semPreco.map((x: any) => x.nome)).toEqual(["Patinho"]);
  });

  it("diz a ORIGEM do preco de cada linha", async () => {
    const { produto, cheddar } = await cenario();
    await prismaTest.stockLote.deleteMany({ where: { insumoId: cheddar.id } });
    await prismaTest.insumo.update({
      where: { id: cheddar.id },
      data: { custoInformado: new Prisma.Decimal("0.05") },
    });

    const res = await daFicha(produto.id);
    const linha = res.body.itens.find((i: any) => i.insumoId === cheddar.id);
    // Custo apoiado em palpite nao tem a mesma cara de um apoiado em nota —
    // e isso precisa aparecer LINHA A LINHA, nao so no total.
    expect(linha.origem).toBe("INFORMADO");
    const blend = res.body.itens.find((i: any) => i.produzido);
    expect(blend.origem).toBe("COMPRA");
  });

  it("produto sem ficha responde sem linhas, e diz que e isso", async () => {
    const { tenant, categoria } = await cenario();
    const semFicha = await prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Agua", preco: 5 },
    });

    const res = await daFicha(semFicha.id);
    expect(res.body.semFicha).toBe(true);
    expect(res.body.itens).toEqual([]);
    expect(res.body.total).toBeNull();
  });

  it("produto de outra loja responde 404", async () => {
    const { produto } = await cenario();
    const outra = await prismaTest.tenant.upsert({
      where: { slug: "test-custo-outra" }, update: {},
      create: { slug: "test-custo-outra", nome: "O", main_color: "#000", OnClose: false },
    });
    const res = await daFicha(produto.id, outra.slug);
    expect(res.statusCode).toBe(404);
  });

  it("id que nao e id responde 400", async () => {
    await cenario();
    const res = mockRes();
    await custoDaFichaDoProduto(
      { params: { tenantSlug: SLUG, productId: "abc" } } as any, res);
    expect(res.statusCode).toBe(400);
  });
});
