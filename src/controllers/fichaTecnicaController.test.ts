import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import {
  listarFichas,
  obterFicha,
  salvarFicha,
  salvarFichaDeInsumo,
  obterUsoDoInsumo,
  obterFichaDeInsumo,
} from "./fichaTecnicaController";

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

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

async function montarProduto(tenantId: number, nome = "Pizza") {
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenantId, nome: "Cat" },
  });
  return prismaTest.product.create({
    data: { id_tenant: tenantId, id_category: cat.id, nome, preco: 10 },
  });
}

async function montarInsumo(tenantId: number, nome: string) {
  return prismaTest.insumo.create({
    data: { tenantId, nome, unidadeBase: "g" },
  });
}

describe("fichaTecnicaController", () => {
  beforeEach(async () => {
    // limparEstoque zera Insumo/FichaTecnica(Item)/Stock/StockMovement.
    // Tenant/Product/Category ficam de fora de propósito (outros arquivos
    // de teste também usam o banco compartilhado); cada teste aqui cria
    // seu próprio Product e Insumo, então produtos "orfãos" de execuções
    // anteriores não afetam nenhuma asserção.
    await limparEstoque();
  });

  describe("salvarFicha (ficha de produto)", () => {
    it("DÍVIDA 1 — recusa insumo de outro tenant com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const t2 = await montarTenant("test-ficha-t2");
      const produto = await montarProduto(t1.id);
      const insumoDeOutroTenant = await montarInsumo(t2.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        body: {
          itens: [{ insumoId: insumoDeOutroTenant.id, quantidade: "100" }],
        },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Insumo inexistente ou de outro tenant.");

      const ficha = await prismaTest.fichaTecnica.findFirst({
        where: { productId: produto.id },
      });
      expect(ficha).toBeNull();
    });

    it("DÍVIDA 2 — grava productId preenchido com insumoId nulo", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        body: { itens: [{ insumoId: queijo.id, quantidade: "100" }] },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      expect(res.statusCode).toBe(200);
      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { productId: produto.id },
      });
      expect(ficha.productId).toBe(produto.id);
      expect(ficha.insumoId).toBeNull();
    });

    it("DÍVIDA 3 — grava rendimento 1 mesmo se o corpo tentasse outro valor", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        // rendimento não é um campo aceito por salvarFicha — mesmo
        // presente no corpo, não deve influenciar o valor gravado.
        body: {
          rendimento: "2",
          itens: [{ insumoId: queijo.id, quantidade: "100" }],
        },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { productId: produto.id },
      });
      expect(ficha.rendimento.toString()).toBe("1");
    });

    it("recusa quantidade <= 0 com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        body: { itens: [{ insumoId: queijo.id, quantidade: "0" }] },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Quantidade deve ser maior que zero.");
    });

    it("upsert substitui os itens antigos pelos novos", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");
      const molho = await montarInsumo(t1.id, "Molho");

      const res1 = mockRes();
      await salvarFicha(
        {
          params: { tenantSlug: t1.slug, productId: String(produto.id) },
          body: { itens: [{ insumoId: queijo.id, quantidade: "100" }] },
        } as any,
        res1
      );
      expect(res1.statusCode).toBe(200);

      const res2 = mockRes();
      await salvarFicha(
        {
          params: { tenantSlug: t1.slug, productId: String(produto.id) },
          body: { itens: [{ insumoId: molho.id, quantidade: "50" }] },
        } as any,
        res2
      );
      expect(res2.statusCode).toBe(200);

      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { productId: produto.id },
        include: { itens: true },
      });
      expect(ficha.itens).toHaveLength(1);
      expect(ficha.itens[0].insumoId).toBe(molho.id);
    });
  });

  describe("obterFicha", () => {
    it("retorna itens vazios quando não há ficha cadastrada", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
      };
      const res = mockRes();
      await obterFicha(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.itens).toEqual([]);
    });

    it("retorna os itens com nome e unidade do insumo", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      await salvarFicha(
        {
          params: { tenantSlug: t1.slug, productId: String(produto.id) },
          body: { itens: [{ insumoId: queijo.id, quantidade: "200" }] },
        } as any,
        mockRes()
      );

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
      };
      const res = mockRes();
      await obterFicha(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.rendimento).toBe("1");
      expect(res.body.itens).toEqual([
        { insumoId: queijo.id, nome: "Queijo", unidadeBase: "g", quantidade: "200" },
      ]);
    });
  });

  describe("salvarFichaDeInsumo (ficha de insumo produzido)", () => {
    it("DÍVIDA 1 — recusa insumo consumido de outro tenant com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const t2 = await montarTenant("test-ficha-t2");
      const massa = await montarInsumo(t1.id, "Massa");
      const farinhaDeOutroTenant = await montarInsumo(t2.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: farinhaDeOutroTenant.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Insumo inexistente ou de outro tenant.");

      const ficha = await prismaTest.fichaTecnica.findFirst({
        where: { insumoId: massa.id },
      });
      expect(ficha).toBeNull();
    });

    it("DÍVIDA 1 — recusa quando o próprio insumo alvo é de outro tenant", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const t2 = await montarTenant("test-ficha-t2");
      const massaDeOutroTenant = await montarInsumo(t2.id, "Massa");
      const farinha = await montarInsumo(t1.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massaDeOutroTenant.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: farinha.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Insumo inexistente ou de outro tenant.");
    });

    it("DÍVIDA 2 — grava insumoId preenchido com productId nulo", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");
      const farinha = await montarInsumo(t1.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: farinha.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(200);
      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { insumoId: massa.id },
      });
      expect(ficha.insumoId).toBe(massa.id);
      expect(ficha.productId).toBeNull();
      expect(ficha.rendimento.toString()).toBe("10");
    });

    it("recusa autorreferência direta (massa consumindo massa) com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: massa.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe(
        "Ficha criaria dependência circular entre insumos."
      );
    });

    it("recusa ciclo indireto formado via ficha já cadastrada", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");
      const preMassa = await montarInsumo(t1.id, "Pre-massa");

      // pre-massa já consome massa
      const res1 = mockRes();
      await salvarFichaDeInsumo(
        {
          params: { tenantSlug: t1.slug, insumoId: String(preMassa.id) },
          body: { rendimento: "5", itens: [{ insumoId: massa.id, quantidade: "300" }] },
        } as any,
        res1
      );
      expect(res1.statusCode).toBe(200);

      // agora massa tentaria consumir pre-massa: ciclo
      const res2 = mockRes();
      await salvarFichaDeInsumo(
        {
          params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
          body: { rendimento: "10", itens: [{ insumoId: preMassa.id, quantidade: "500" }] },
        } as any,
        res2
      );

      expect(res2.statusCode).toBe(400);
      expect(res2.body.error).toBe(
        "Ficha criaria dependência circular entre insumos."
      );
    });

    it("recusa rendimento <= 0 com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");
      const farinha = await montarInsumo(t1.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "0",
          itens: [{ insumoId: farinha.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("rendimento deve ser maior que zero.");
    });
  });
});

describe("obterUsoDoInsumo", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("lista o produto e o insumo produzido que consomem o insumo", async () => {
    const t = await montarTenant("test-uso-t1");
    const produto = await montarProduto(t.id, "Pizza Calabresa");
    const queijo = await montarInsumo(t.id, "Queijo");
    const massa = await montarInsumo(t.id, "Massa recheada");

    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: t.id,
        productId: produto.id,
        itens: { create: [{ insumoId: queijo.id, quantidade: "120" }] },
      },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: t.id,
        insumoId: massa.id,
        itens: { create: [{ insumoId: queijo.id, quantidade: "50" }] },
      },
    });

    const req: any = { params: { tenantSlug: t.slug, insumoId: String(queijo.id) } };
    const res = mockRes();
    await obterUsoDoInsumo(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.usos).toEqual(
      expect.arrayContaining([
        { tipo: "PRODUTO", id: produto.id, nome: "Pizza Calabresa", quantidade: "120", ativo: true },
        { tipo: "INSUMO", id: massa.id, nome: "Massa recheada", quantidade: "50", ativo: true },
      ])
    );
  });

  it("nao vaza a receita de outro tenant que usa um insumo de mesmo id", async () => {
    const t1 = await montarTenant("test-uso-t1");
    const t2 = await montarTenant("test-uso-t2");
    const queijo = await montarInsumo(t1.id, "Queijo");
    const produtoAlheio = await montarProduto(t2.id, "Pizza do vizinho");

    // A ficha do t2 aponta para o insumo do t1: e o cenario que o filtro por
    // tenant tem de barrar. Sem ele, consultar o queijo do t1 revelaria um
    // produto que nao pertence a esse estabelecimento.
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: t2.id,
        productId: produtoAlheio.id,
        itens: { create: [{ insumoId: queijo.id, quantidade: "999" }] },
      },
    });

    const req: any = { params: { tenantSlug: t1.slug, insumoId: String(queijo.id) } };
    const res = mockRes();
    await obterUsoDoInsumo(req, res);

    expect(res.body.usos).toEqual([]);
  });

  it("devolve 404 quando o insumo nao existe no tenant", async () => {
    const t = await montarTenant("test-uso-t1");

    const req: any = { params: { tenantSlug: t.slug, insumoId: "999999" } };
    const res = mockRes();
    await obterUsoDoInsumo(req, res);

    expect(res.statusCode).toBe(404);
  });

  // Guarda contra a forma tentadora (e errada) de escrever o 404 acima:
  // "nenhum item encontrado -> 404". Um insumo recem-cadastrado, que ainda
  // nao entra em receita nenhuma, e caso normal e responde 200 com [].
  it("devolve 200 e lista vazia para insumo que existe mas nao e usado", async () => {
    const t = await montarTenant("test-uso-t1");
    const orfao = await montarInsumo(t.id, "Guardanapo");

    const req: any = { params: { tenantSlug: t.slug, insumoId: String(orfao.id) } };
    const res = mockRes();
    await obterUsoDoInsumo(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.usos).toEqual([]);
  });

  // A deriva de status do §4.3 das pendencias (mesmo erro devolvendo 400
  // numa rota, 404 noutra, 500 numa terceira) nao ganha mais uma rota:
  // este controller ja usa 400 em id malformado (ver obterFicha).
  it("recusa insumoId malformado com 400", async () => {
    const t = await montarTenant("test-uso-t1");

    const req: any = { params: { tenantSlug: t.slug, insumoId: "abc" } };
    const res = mockRes();
    await obterUsoDoInsumo(req, res);

    expect(res.statusCode).toBe(400);
  });
});

describe("obterFichaDeInsumo", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("devolve a receita com nome e unidade de cada item, mais o rendimento", async () => {
    const t = await montarTenant("test-fichains-t1");
    const massa = await montarInsumo(t.id, "Massa");
    const farinha = await montarInsumo(t.id, "Farinha");

    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: t.id,
        insumoId: massa.id,
        rendimento: "1000",
        itens: { create: [{ insumoId: farinha.id, quantidade: "600" }] },
      },
    });

    const req: any = { params: { tenantSlug: t.slug, insumoId: String(massa.id) } };
    const res = mockRes();
    await obterFichaDeInsumo(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      insumoId: massa.id,
      rendimento: "1000",
      itens: [
        { insumoId: farinha.id, nome: "Farinha", unidadeBase: "g", quantidade: "600" },
      ],
    });
  });

  it("nao vaza a receita quando a ficha pertence a outro tenant", async () => {
    const t1 = await montarTenant("test-fichains-t1");
    const t2 = await montarTenant("test-fichains-t2");
    const massa = await montarInsumo(t1.id, "Massa");
    const segredo = await montarInsumo(t2.id, "Tempero secreto");

    // Ficha do t2 apontando para o insumo do t1: sem o filtro por tenant na
    // consulta da ficha, pedir a receita da Massa do t1 devolveria a receita
    // que o t2 gravou.
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: t2.id,
        insumoId: massa.id,
        rendimento: "999",
        itens: { create: [{ insumoId: segredo.id, quantidade: "42" }] },
      },
    });

    const req: any = { params: { tenantSlug: t1.slug, insumoId: String(massa.id) } };
    const res = mockRes();
    await obterFichaDeInsumo(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.itens).toEqual([]);
    expect(res.body.rendimento).toBe("1");
  });

  it("devolve 200 e receita vazia para insumo sem ficha de producao", async () => {
    const t = await montarTenant("test-fichains-t1");
    const comprado = await montarInsumo(t.id, "Farinha");

    const req: any = { params: { tenantSlug: t.slug, insumoId: String(comprado.id) } };
    const res = mockRes();
    await obterFichaDeInsumo(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.itens).toEqual([]);
  });

  it("devolve 404 quando o insumo nao existe no tenant", async () => {
    const t = await montarTenant("test-fichains-t1");

    const req: any = { params: { tenantSlug: t.slug, insumoId: "999999" } };
    const res = mockRes();
    await obterFichaDeInsumo(req, res);

    expect(res.statusCode).toBe(404);
  });

  /**
   * O catalogo existe para copiar receita entre produtos parecidos. Ele e a
   * unica lista que diz O QUE da para copiar, entao o que ele omite nao
   * existe para quem usa a tela.
   */
  describe("listarFichas (catalogo para copiar)", () => {
    it("lista produto e insumo com o numero de itens, em ordem alfabetica", async () => {
      const t = await montarTenant("test-catalogo-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      const bacon = await montarInsumo(t.id, "Bacon");
      const produto = await montarProduto(t.id, "Zebra Burger");
      const produzido = await montarInsumo(t.id, "Blend");

      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id,
          productId: produto.id,
          itens: { create: [{ insumoId: queijo.id, quantidade: "50" },
                            { insumoId: bacon.id, quantidade: "20" }] },
        },
      });
      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id,
          insumoId: produzido.id,
          rendimento: "120",
          itens: { create: [{ insumoId: queijo.id, quantidade: "90" }] },
        },
      });

      const res = mockRes();
      await listarFichas({ params: { tenantSlug: t.slug } } as any, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.map((l: any) => l.nome)).toEqual(["Blend", "Zebra Burger"]);

      const blend = res.body.find((l: any) => l.nome === "Blend");
      expect(blend).toMatchObject({
        tipo: "INSUMO",
        alvoId: produzido.id,
        itens: 1,
        rendimento: "120",
      });
      const burger = res.body.find((l: any) => l.nome === "Zebra Burger");
      expect(burger).toMatchObject({ tipo: "PRODUTO", alvoId: produto.id, itens: 2 });
    });

    /** Escolher uma receita vazia levaria a pessoa a um caminho sem fim. */
    it("omite ficha sem nenhum item", async () => {
      const t = await montarTenant("test-catalogo-t2");
      const produto = await montarProduto(t.id, "Vazio");
      await prismaTest.fichaTecnica.create({
        data: { tenantId: t.id, productId: produto.id },
      });

      const res = mockRes();
      await listarFichas({ params: { tenantSlug: t.slug } } as any, res);
      expect(res.body).toEqual([]);
    });

    it("nao mostra a receita de outro tenant", async () => {
      const t1 = await montarTenant("test-catalogo-t3");
      const t2 = await montarTenant("test-catalogo-t4");
      const insumo = await montarInsumo(t2.id, "Alho");
      const alheio = await montarProduto(t2.id, "Produto Alheio");
      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t2.id,
          productId: alheio.id,
          itens: { create: [{ insumoId: insumo.id, quantidade: "1" }] },
        },
      });

      const res = mockRes();
      await listarFichas({ params: { tenantSlug: t1.slug } } as any, res);
      expect(res.body).toEqual([]);
    });

    it("devolve 404 quando o tenant nao existe", async () => {
      const res = mockRes();
      await listarFichas({ params: { tenantSlug: "nao-existe" } } as any, res);
      expect(res.statusCode).toBe(404);
    });
  });
});
