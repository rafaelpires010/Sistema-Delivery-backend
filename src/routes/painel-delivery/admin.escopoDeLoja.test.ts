/**
 * Uma loja nao alcanca os dados da outra pelo painel.
 *
 * O `verifyJWT` prova que o token vale; nunca provou que o dono dele e da
 * loja do `:tenantSlug`. E os controllers resolvem a loja pelo slug que o
 * CHAMADOR escolhe. Enquanto as rotas do painel tinham so o `verifyJWT`,
 * qualquer lojista logado operava sobre a loja do vizinho.
 *
 * Os testes cobrem as duas metades da tranca, do mesmo jeito que
 * `complementsController.isolamento.test.ts` fez com os grupos:
 *
 *   - o PORTAO: a tabela de rotas poe `exigirMembroDoTenant` logo depois do
 *     `verifyJWT` em toda rota com `:tenantSlug`;
 *   - a FECHADURA: a consulta do controller recusa o id alheio mesmo quando
 *     chamada direto, sem passar por rota nenhuma.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../../test/db";
import adminRouter from "./admin";
import { verifyJWT } from "../../middlewares/jwt";
import { exigirMembroDoTenant } from "../../middlewares/tenantMembership";
import {
  updateTenantEnder,
  updateTenantFunc,
  updateTenantInfos,
  updateTenantLayout,
  updateTenantZone,
} from "../../controllers/tenantController";
import {
  deleteCategory,
  toggleCategoryStatus,
  updateCategory,
} from "../../controllers/categoriesController";
import {
  createProduct,
  deleteProduct,
  toggleProductStatus,
  updateProduct,
} from "../../controllers/productController";
import { getOrderById } from "../../controllers/orderController";
import { deleteBannerByID } from "../../controllers/bannerController";
import { deleteCupom, updateCupom } from "../../controllers/CuponsController";
import { updateCampanha } from "../../controllers/campanhasController";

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
  res.send = (body?: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

const SLUG_A = "test-escopo-a";
const SLUG_B = "test-escopo-b";

/** Apaga a loja e tudo que pende dela, na ordem das chaves estrangeiras. */
async function limpar(slug: string) {
  const loja = await prismaTest.tenant.findUnique({ where: { slug } });
  if (!loja) return;
  await prismaTest.order_Status.deleteMany({
    where: { order: { id_tenant: loja.id } },
  });
  await prismaTest.order_Product.deleteMany({
    where: { order: { id_tenant: loja.id } },
  });
  await prismaTest.order_User.deleteMany({
    where: { order: { id_tenant: loja.id } },
  });
  await prismaTest.order.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.campanhas.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.cupons.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.formasPagamento.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.banner.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.complement.deleteMany({
    where: { complements: { id_tenant: loja.id } },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.zone.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.tenantInfo.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.tenantFuncionamento.deleteMany({
    where: { tenantId: loja.id },
  });
  await prismaTest.userTenant.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.tenant.delete({ where: { id: loja.id } });
}

/** Uma loja completa, para poder comparar cada campo antes e depois. */
async function montar(slug: string, nome: string, cor: string) {
  const loja = await prismaTest.tenant.create({
    // `img` preenchida porque o updateTenantSchema valida `img` como string:
    // com `null` no banco a validacao recusa o salvamento do layout, e o
    // teste de caminho feliz abaixo mediria a validacao em vez do escopo.
    data: {
      slug,
      nome,
      main_color: cor,
      OnClose: false,
      img: `https://exemplo/${slug}-logo.png`,
    },
  });
  await prismaTest.tenantInfo.create({
    data: {
      tenantId: loja.id,
      cnpj: "00000000000191",
      telefone: `tel-${slug}`,
      /**
       * `whatsapp` e `instagram` preenchidos NAO por capricho: os dois
       * schemas de atualizacao declaram esses campos como
       * `z.string().optional()`, e o controller monta o objeto com
       * `campo ?? valorAtual`. Com `null` no banco o safeParse recusa e a
       * loja leva 400 ao salvar a propria aba de informacoes. E defeito
       * antigo, sem relacao com autenticacao — esta anotado no relatorio.
       * Aqui os campos vao preenchidos para o teste medir o escopo, e nao
       * essa validacao.
       */
       whatsapp: `zap-${slug}`,
      instagram: `insta-${slug}`,
      cep: "01001000",
      rua: `Rua ${slug}`,
      numero: "10",
      bairro: "Centro",
      cidade: "Sao Paulo",
      estado: "SP",
      latitude: -23.55,
      longitude: -46.63,
    },
  });
  await prismaTest.tenantFuncionamento.create({
    data: {
      tenantId: loja.id,
      segOpen: "08:00", segClose: "18:00",
      terOpen: "08:00", terClose: "18:00",
      quarOpen: "08:00", quarClose: "18:00",
      quinOpen: "08:00", quinClose: "18:00",
      sexOpen: "08:00", sexClose: "18:00",
      sabOpen: "08:00", sabClose: "18:00",
      domOpen: "08:00", domClose: "18:00",
    },
  });
  await prismaTest.zone.create({
    data: {
      tenantId: loja.id,
      maxDistanceKm: 10,
      fixedFee: 7,
      fixedDistanceKm: 3,
      additionalKmFee: 2,
      // Mesmo motivo do whatsapp acima: `tempoMaxEntre` null faz o
      // updateTenantZoneSchema recusar o salvamento inteiro.
      tempoMaxEntre: 45,
    },
  });
  const categoria = await prismaTest.category.create({
    data: { id_tenant: loja.id, nome: `Lanches ${slug}` },
  });
  const produto = await prismaTest.product.create({
    data: {
      id_tenant: loja.id,
      id_category: categoria.id,
      nome: `Burguer ${slug}`,
      preco: 35,
    },
  });
  const grupo = await prismaTest.complements.create({
    data: { id_tenant: loja.id, nome: `Molhos ${slug}`, ativo: true },
  });
  const banner = await prismaTest.banner.create({
    data: { id_tenant: loja.id, img: `https://exemplo/${slug}.png` },
  });
  const cupom = await prismaTest.cupons.create({
    data: {
      tenantId: loja.id,
      codigo: `CUPOM-${slug}`,
      desconto: 10,
      tipoDesconto: "percentual",
    },
  });
  const campanha = await prismaTest.campanhas.create({
    data: {
      tenantId: loja.id,
      nome: `Campanha ${slug}`,
      descricao: "d",
      img: "https://exemplo/c.png",
      cupomId: cupom.id,
    },
  });
  const formaPagamento = await prismaTest.formasPagamento.create({
    data: { tenantId: loja.id, nome: "Dinheiro", tipo: "DINHEIRO" },
  });
  const pedido = await prismaTest.order.create({
    data: {
      id_tenant: loja.id,
      formaPagamentoId: formaPagamento.id,
      troco: 0,
      shippingPrice: 0,
      preco: 35,
      subtotal: 35,
      status: "pending",
      origem: "DELIVERY",
      tempo_estimado: 30,
    },
  });
  await prismaTest.order_User.create({
    data: {
      orderId: pedido.id,
      nome: `Cliente da ${slug}`,
      telefone: "11999990000",
    },
  });

  return { loja, categoria, produto, grupo, banner, cupom, campanha, pedido };
}

type Cenario = {
  a: Awaited<ReturnType<typeof montar>>;
  b: Awaited<ReturnType<typeof montar>>;
};

async function cenario(): Promise<Cenario> {
  await limpar(SLUG_A);
  await limpar(SLUG_B);
  return {
    a: await montar(SLUG_A, "Loja A", "#aaaaaa"),
    b: await montar(SLUG_B, "Loja B", "#bbbbbb"),
  };
}

/** Requisicao do lojista da loja A apontando para uma linha da loja B. */
const comoLojaA = (params: Record<string, string>, body: any = {}) =>
  ({ params: { tenantSlug: SLUG_A, ...params }, body }) as any;

describe("lojista da loja A sobre dados da loja B", () => {
  let c: Cenario;

  beforeEach(async () => {
    c = await cenario();
  });

  // ---- configuracoes da loja -------------------------------------------
  //
  // Aqui o `:tenantId` da URL e o unico dado que os controllers usavam, e ele
  // e global: o middleware amarra o chamador ao SLUG, mas /admin/loja-a/
  // zones/<id da loja B> passava por ele e reescrevia a loja B.

  it("nao muda o preco de entrega da loja B", async () => {
    const res = mockRes();

    await updateTenantZone(
      comoLojaA({ tenantId: String(c.b.loja.id) }, { fixedFee: 0, maxDistanceKm: 999 }),
      res
    );

    expect(res.statusCode).toBe(404);
    const zona = await prismaTest.zone.findUnique({
      where: { tenantId: c.b.loja.id },
    });
    expect(zona?.fixedFee).toBe(7);
    expect(zona?.maxDistanceKm).toBe(10);
  });

  it("nao muda o horario de funcionamento da loja B", async () => {
    const res = mockRes();

    await updateTenantFunc(
      comoLojaA({ tenantId: String(c.b.loja.id) }, { segOpen: "23:58" }),
      res
    );

    expect(res.statusCode).toBe(404);
    const horario = await prismaTest.tenantFuncionamento.findUnique({
      where: { tenantId: c.b.loja.id },
    });
    expect(horario?.segOpen).toBe("08:00");
  });

  it("nao muda o telefone da loja B", async () => {
    const res = mockRes();

    await updateTenantInfos(
      comoLojaA({ tenantId: String(c.b.loja.id) }, { telefone: "11000000000" }),
      res
    );

    expect(res.statusCode).toBe(404);
    const info = await prismaTest.tenantInfo.findUnique({
      where: { tenantId: c.b.loja.id },
    });
    expect(info?.telefone).toBe(`tel-${SLUG_B}`);
  });

  it("nao muda o endereco da loja B", async () => {
    const res = mockRes();

    await updateTenantEnder(
      comoLojaA({ tenantId: String(c.b.loja.id) }, { rua: "Rua Sequestrada" }),
      res
    );

    expect(res.statusCode).toBe(404);
    const info = await prismaTest.tenantInfo.findUnique({
      where: { tenantId: c.b.loja.id },
    });
    expect(info?.rua).toBe(`Rua ${SLUG_B}`);
  });

  it("nao muda o nome e a cor da loja B", async () => {
    const res = mockRes();

    await updateTenantLayout(
      comoLojaA({ tenantId: String(c.b.loja.id) }, { nome: "Sequestrada", main_color: "#ff0000" }),
      res
    );

    expect(res.statusCode).toBe(404);
    const loja = await prismaTest.tenant.findUnique({
      where: { id: c.b.loja.id },
    });
    expect(loja?.nome).toBe("Loja B");
    expect(loja?.main_color).toBe("#bbbbbb");
  });

  // ---- cardapio ---------------------------------------------------------

  it("nao renomeia a categoria da loja B", async () => {
    const res = mockRes();

    await updateCategory(
      comoLojaA({ categoryId: String(c.b.categoria.id) }, { nome: "Sequestrada" }),
      res
    );

    expect(res.statusCode).toBe(404);
    const categoria = await prismaTest.category.findUnique({
      where: { id: c.b.categoria.id },
    });
    expect(categoria?.nome).toBe(`Lanches ${SLUG_B}`);
  });

  it("nao apaga a categoria da loja B", async () => {
    const res = mockRes();

    await deleteCategory(comoLojaA({ categoryId: String(c.b.categoria.id) }), res);

    expect(res.statusCode).toBe(404);
    expect(
      await prismaTest.category.findUnique({ where: { id: c.b.categoria.id } })
    ).not.toBeNull();
  });

  it("nao desliga a categoria da loja B", async () => {
    const res = mockRes();

    await toggleCategoryStatus(
      comoLojaA({ categoryId: String(c.b.categoria.id) }),
      res
    );

    expect(res.statusCode).toBe(404);
    const categoria = await prismaTest.category.findUnique({
      where: { id: c.b.categoria.id },
    });
    expect(categoria?.ativo).toBe(true);
  });

  it("nao muda o preco do produto da loja B", async () => {
    const res = mockRes();

    await updateProduct(
      comoLojaA({ productId: String(c.b.produto.id) }, { nome: "Sequestrado", preco: 0.01 }),
      res
    );

    expect(res.statusCode).toBe(404);
    const produto = await prismaTest.product.findUnique({
      where: { id: c.b.produto.id },
    });
    expect(produto?.nome).toBe(`Burguer ${SLUG_B}`);
    expect(produto?.preco).toBe(35);
  });

  it("nao apaga o produto da loja B", async () => {
    const res = mockRes();

    await deleteProduct(comoLojaA({ productId: String(c.b.produto.id) }), res);

    expect(res.statusCode).toBe(404);
    expect(
      await prismaTest.product.findUnique({ where: { id: c.b.produto.id } })
    ).not.toBeNull();
  });

  it("nao desliga o produto da loja B", async () => {
    const res = mockRes();

    await toggleProductStatus(
      comoLojaA({ productId: String(c.b.produto.id) }),
      res
    );

    expect(res.statusCode).toBe(404);
    const produto = await prismaTest.product.findUnique({
      where: { id: c.b.produto.id },
    });
    expect(produto?.ativo).toBe(true);
  });

  /**
   * O id do grupo chega pelo CORPO, onde o middleware de rota nao alcanca:
   * a rota e `/loja-a/products/<produto de A>`, legitima do inicio ao fim,
   * e so o `complementsGroupIds` aponta para fora.
   */
  it("nao leva o grupo de complementos da loja B para um produto proprio", async () => {
    const res = mockRes();

    await updateProduct(
      comoLojaA(
        { productId: String(c.a.produto.id) },
        { complementsGroupIds: [c.b.grupo.id] }
      ),
      res
    );

    expect(res.statusCode).toBe(404);
    const produto = await prismaTest.product.findUnique({
      where: { id: c.a.produto.id },
      include: { complements: { select: { id: true } } },
    });
    expect(produto?.complements).toEqual([]);
  });

  it("nao cria produto ja ligado ao grupo de complementos da loja B", async () => {
    const antes = await prismaTest.product.count({
      where: { id_tenant: c.a.loja.id },
    });
    const res = mockRes();

    await createProduct(
      comoLojaA(
        {},
        {
          nome: "Novo da A",
          id_category: String(c.a.categoria.id),
          preco: "10",
          complementsGroupIds: [c.b.grupo.id],
        }
      ),
      res
    );

    expect(res.statusCode).toBe(404);
    expect(
      await prismaTest.product.count({ where: { id_tenant: c.a.loja.id } })
    ).toBe(antes);
  });

  // ---- pedidos, banners, cupons e campanhas -----------------------------

  /**
   * O id do pedido e um inteiro sequencial e a busca era `where: { id }`.
   * Nem era preciso adivinhar: bastava contar para cima e ler nome,
   * telefone e endereco dos clientes de qualquer loja.
   */
  it("nao le o pedido da loja B", async () => {
    const res = mockRes();

    await getOrderById(comoLojaA({ id: String(c.b.pedido.id) }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body?.order_user).toBeUndefined();
  });

  it("nao apaga o banner da loja B", async () => {
    const res = mockRes();

    await deleteBannerByID(comoLojaA({ bannerId: String(c.b.banner.id) }), res);

    expect(res.statusCode).toBe(404);
    expect(
      await prismaTest.banner.findUnique({ where: { id: c.b.banner.id } })
    ).not.toBeNull();
  });

  it("nao muda o desconto do cupom da loja B", async () => {
    const res = mockRes();

    await updateCupom(
      comoLojaA({ cupomId: String(c.b.cupom.id) }, { desconto: 99 }),
      res
    );

    expect(res.statusCode).toBe(404);
    const cupom = await prismaTest.cupons.findUnique({
      where: { id: c.b.cupom.id },
    });
    expect(cupom?.desconto).toBe(10);
  });

  it("nao apaga o cupom da loja B", async () => {
    const res = mockRes();

    await deleteCupom(comoLojaA({ cupomId: String(c.b.cupom.id) }), res);

    expect(res.statusCode).toBe(404);
    expect(
      await prismaTest.cupons.findUnique({ where: { id: c.b.cupom.id } })
    ).not.toBeNull();
  });

  it("nao aponta uma campanha propria para o cupom da loja B", async () => {
    const res = mockRes();

    await updateCampanha(
      comoLojaA(
        { campanhaId: String(c.a.campanha.id) },
        { cupomId: String(c.b.cupom.id) }
      ),
      res
    );

    expect(res.statusCode).toBe(404);
    const campanha = await prismaTest.campanhas.findUnique({
      where: { id: c.a.campanha.id },
    });
    expect(campanha?.cupomId).toBe(c.a.cupom.id);
  });
});

/**
 * O CAMINHO FELIZ, que e a outra forma de errar.
 *
 * Os testes acima so sabem dizer que a loja A nao alcanca a loja B. Uma
 * trava que recusasse TUDO passaria nos dezoito — e o lojista levaria 404 ao
 * salvar a propria loja, que e o estrago oposto e igualmente caro.
 *
 * O risco e concreto: `lojaDaRota` e codigo novo e esta no caminho de
 * salvamento das cinco telas de configuracao. Se comparasse o campo errado,
 * nada acima acusaria.
 */
describe("a loja salva a propria configuracao", () => {
  let c: Cenario;

  beforeEach(async () => {
    c = await cenario();
  });

  /** A loja A mexendo na loja A: slug e tenantId do mesmo dono. */
  const comoDona = (params: Record<string, string>, body: any = {}) =>
    ({
      params: { tenantSlug: SLUG_A, tenantId: String(c.a.loja.id), ...params },
      body,
    }) as any;

  it("salva as proprias informacoes", async () => {
    const res = mockRes();

    await updateTenantInfos(comoDona({}, { telefone: "11988887777" }), res);

    expect(res.statusCode).toBe(200);
    const info = await prismaTest.tenantInfo.findUnique({
      where: { tenantId: c.a.loja.id },
    });
    expect(info?.telefone).toBe("11988887777");
  });

  it("salva a propria zona de entrega", async () => {
    const res = mockRes();

    await updateTenantZone(comoDona({}, { fixedFee: 12, maxDistanceKm: 8 }), res);

    expect(res.statusCode).toBe(200);
    const zona = await prismaTest.zone.findUnique({
      where: { tenantId: c.a.loja.id },
    });
    expect(zona?.fixedFee).toBe(12);
    expect(zona?.maxDistanceKm).toBe(8);
  });

  it("salva o proprio horario de funcionamento", async () => {
    const res = mockRes();

    await updateTenantFunc(comoDona({}, { segOpen: "09:30" }), res);

    expect(res.statusCode).toBe(200);
    const horario = await prismaTest.tenantFuncionamento.findUnique({
      where: { tenantId: c.a.loja.id },
    });
    expect(horario?.segOpen).toBe("09:30");
  });

  it("salva o proprio endereco", async () => {
    const res = mockRes();

    await updateTenantEnder(comoDona({}, { rua: "Rua Nova da A" }), res);

    expect(res.statusCode).toBe(200);
    const info = await prismaTest.tenantInfo.findUnique({
      where: { tenantId: c.a.loja.id },
    });
    expect(info?.rua).toBe("Rua Nova da A");
  });

  it("salva o proprio layout", async () => {
    const res = mockRes();

    await updateTenantLayout(
      comoDona({}, { nome: "Loja A Renovada", main_color: "#123456" }),
      res
    );

    expect(res.statusCode).toBe(200);
    const loja = await prismaTest.tenant.findUnique({
      where: { id: c.a.loja.id },
    });
    expect(loja?.nome).toBe("Loja A Renovada");
    expect(loja?.main_color).toBe("#123456");
  });

  it("edita o proprio produto e liga um grupo proprio nele", async () => {
    const res = mockRes();

    await updateProduct(
      comoDona(
        { productId: String(c.a.produto.id) },
        { preco: 42, complementsGroupIds: [c.a.grupo.id] }
      ),
      res
    );

    expect(res.statusCode).toBe(200);
    const produto = await prismaTest.product.findUnique({
      where: { id: c.a.produto.id },
      include: { complements: { select: { id: true } } },
    });
    expect(produto?.preco).toBe(42);
    expect(produto?.complements).toEqual([{ id: c.a.grupo.id }]);
  });
});

/**
 * A outra metade: o portao na rota.
 *
 * As consultas acima recusam o id alheio, mas quem decide se o chamador e
 * desta loja e o `exigirMembroDoTenant`. Ler a tabela de rotas e a unica
 * forma barata de fixar isso para TODAS as rotas de uma vez, inclusive as
 * que nenhum teste exercita.
 */
describe("tabela de rotas do painel", () => {
  const rotas = (adminRouter as any).stack
    .filter((camada: any) => camada.route)
    .map((camada: any) => ({
      metodo: Object.keys(camada.route.methods)[0].toUpperCase(),
      caminho: camada.route.path as string,
      handlers: camada.route.stack.map((h: any) => h.handle),
    }));

  /**
   * As quatro rotas em que o `:tenantSlug` NAO e uma loja.
   *
   * O painel as chama com o slug literal "all" (`Users.tsx:192,463,603` e o
   * modal de edicao). Os quatro controllers ignoram o segmento e se escopam
   * pelo usuario do token. Por um dia elas levaram `exigirMembroDoTenant`,
   * que procurou uma loja chamada "all", nao achou e devolveu 403: a tela de
   * usuarios inteira parou. O motivo fica escrito aqui para que a proxima
   * pessoa nao "conserte" a excecao de volta.
   */
  const SLUG_NAO_E_LOJA: Record<string, string> = {
    "GET /:tenantSlug/roles": "catalogo global; painel chama com 'all'",
    "GET /:tenantSlug/claims": "catalogo global; painel chama com 'all'",
    "GET /:tenantSlug/usersTenant":
      "devolve as lojas DO TOKEN; painel chama com 'all'",
    "POST /:tenantSlug/users":
      "confere o vinculo de cada tenantId do corpo; painel chama com 'all'",
  };

  it("exige membro do tenant em toda rota com :tenantSlug", () => {
    const comSlug = rotas.filter((r: any) => r.caminho.includes(":tenantSlug"));

    // Vale a pena afirmar o tamanho: uma rota nova com :tenantSlug entra
    // nesta conta sozinha e o laco abaixo cobra o middleware dela.
    expect(comSlug.length).toBeGreaterThan(100);

    for (const rota of comSlug) {
      const nome = `${rota.metodo} ${rota.caminho}`;
      if (nome in SLUG_NAO_E_LOJA) {
        // Continuam exigindo token, so nao a loja da URL.
        expect(rota.handlers[0], nome).toBe(verifyJWT);
        expect(rota.handlers, nome).not.toContain(exigirMembroDoTenant);
        continue;
      }
      expect(rota.handlers.slice(0, 2), nome).toEqual([
        verifyJWT,
        exigirMembroDoTenant,
      ]);
    }
  });

  /**
   * As rotas SEM `:tenantSlug` nao tem como usar o middleware — nao ha loja
   * na URL para amarrar o chamador. A lista e fechada de proposito: uma rota
   * nova sem slug tem de ser decidida a mao, e nao herdar silenciosamente a
   * excecao.
   */
  it("so estas rotas ficam fora do escopo de loja", () => {
    const semSlug = rotas
      .filter((r: any) => !r.caminho.includes(":tenantSlug"))
      .map((r: any) => `${r.metodo} ${r.caminho}`)
      .sort();

    expect(semSlug).toEqual([
      "GET /ping",
      "GET /user/:userId",
      "GET /user/tenants",
      "GET /user/tenants",
      "POST /signin",
      "PUT /users/:userId/toggle-status",
    ]);
  });
});
