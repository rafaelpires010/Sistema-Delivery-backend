import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import {
  UNIDADES_VALIDAS,
  validarUnidade,
  criarInsumo,
  atualizarInsumo,
  listarInsumos,
  lerCategoria,
  chaveDaCategoria,
  reusarGrafia,
  MAX_CATEGORIA,
} from "./insumoController";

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

describe("validação de unidade base", () => {
  it("aceita as unidades do domínio", () => {
    for (const u of UNIDADES_VALIDAS) expect(validarUnidade(u)).toBe(true);
  });

  it("recusa unidade fora do conjunto", () => {
    expect(validarUnidade("kg")).toBe(false); // kg vira g na entrada
    expect(validarUnidade("caixa")).toBe(false);
    expect(validarUnidade("")).toBe(false);
  });
});

describe("insumo no banco", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("recusa dois insumos com o mesmo nome no mesmo tenant", async () => {
    const t = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" },
      update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    await prismaTest.insumo.create({
      data: { tenantId: t.id, nome: "Queijo", unidadeBase: "g" },
    });
    await expect(
      prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Queijo", unidadeBase: "g" },
      })
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("recusa atualizar o nome para uma string vazia", async () => {
    const t = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: t.id, nome: "Queijo", unidadeBase: "g" },
    });

    const req: any = {
      params: { tenantSlug: "test-estoque", id: String(insumo.id) },
      body: { nome: "   " },
    };
    const res = mockRes();
    await atualizarInsumo(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("Nome é obrigatório.");

    const naoAlterado = await prismaTest.insumo.findUnique({ where: { id: insumo.id } });
    expect(naoAlterado?.nome).toBe("Queijo");
  });

  describe("listarInsumos — custoMedio derivado de lotes", () => {
    it("calcula custoMedio como média ponderada de lotes positivos, normalizando a string", async () => {
      const t = await prismaTest.tenant.upsert({
        where: { slug: "test-estoque" },
        update: {},
        create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
      });
      const insumo = await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Açúcar", unidadeBase: "g" },
      });

      // Criar stock com saldo
      await prismaTest.stock.create({
        data: {
          tenantId: t.id,
          insumoId: insumo.id,
          quantidade: new Prisma.Decimal("1500"),
        },
      });

      // Dois lotes que produzem uma divisão não-terminante:
      // (1000*0.05 + 500*0.07) / 1500 = 85 / 1500 = 0.0566666...
      // Arredondado a numeric(18,6): 0.056667
      await prismaTest.stockLote.create({
        data: {
          tenantId: t.id,
          insumoId: insumo.id,
          quantidadeInicial: new Prisma.Decimal("1000"),
          quantidade: new Prisma.Decimal("1000"),
          custoUnitario: new Prisma.Decimal("0.05"),
          semOrigem: false,
        },
      });
      await prismaTest.stockLote.create({
        data: {
          tenantId: t.id,
          insumoId: insumo.id,
          quantidadeInicial: new Prisma.Decimal("500"),
          quantidade: new Prisma.Decimal("500"),
          custoUnitario: new Prisma.Decimal("0.07"),
          semOrigem: false,
        },
      });

      const req: any = { params: { tenantSlug: "test-estoque" } };
      const res = mockRes();
      await listarInsumos(req, res);

      expect(res.statusCode).toBeUndefined(); // res.json não retorna statusCode
      expect(res.body).toBeInstanceOf(Array);
      const acucar = res.body.find((i: any) => i.id === insumo.id);
      expect(acucar).toBeDefined();
      expect(acucar.quantidade).toBe("1500");
      // A média ponderada arredondada a 6 decimais é 0.056667,
      // e Prisma.Decimal.toString() normaliza para a representação mínima
      expect(acucar.custoMedio).toBe("0.056667");
    });

    // Atencao: este teste NAO guarda a correcao de precisao — as duas
    // versoes da query devolvem literal nesta perna do CASE. O que ele
    // guarda e a exclusao do lote virtual: sem o filtro
    // `semOrigem = false` no join, o lote abaixo se qualificaria e o
    // custoMedio viria "0.03" em vez de "0".
    it("retorna custoMedio = '0' quando nenhum lote se qualifica", async () => {
      const t = await prismaTest.tenant.upsert({
        where: { slug: "test-estoque" },
        update: {},
        create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
      });
      const insumo = await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Sal", unidadeBase: "g" },
      });

      // Criar stock com saldo zero
      await prismaTest.stock.create({
        data: {
          tenantId: t.id,
          insumoId: insumo.id,
          quantidade: new Prisma.Decimal("0"),
        },
      });

      // Apenas um lote virtual (semOrigem = true), que é excluído
      await prismaTest.stockLote.create({
        data: {
          tenantId: t.id,
          insumoId: insumo.id,
          quantidadeInicial: new Prisma.Decimal("100"),
          quantidade: new Prisma.Decimal("100"),
          custoUnitario: new Prisma.Decimal("0.03"),
          semOrigem: true,
        },
      });

      const req: any = { params: { tenantSlug: "test-estoque" } };
      const res = mockRes();
      await listarInsumos(req, res);

      expect(res.body).toBeInstanceOf(Array);
      const sal = res.body.find((i: any) => i.id === insumo.id);
      expect(sal).toBeDefined();
      expect(sal.custoMedio).toBe("0");
    });

    it("inclui insumo sem lote algum e sem linha em Stock", async () => {
      // O filtro dos lotes esta no ON do LEFT JOIN, nao no WHERE. Se
      // migrasse para o WHERE, o insumo desapareceria da lista em vez de
      // aparecer zerado — um insumo recem-cadastrado sumiria da tela.
      const t = await prismaTest.tenant.upsert({
        where: { slug: "test-estoque" },
        update: {},
        create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
      });
      const insumo = await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Oregano", unidadeBase: "g" },
      });

      const req: any = { params: { tenantSlug: "test-estoque" } };
      const res = mockRes();
      await listarInsumos(req, res);

      const oregano = res.body.find((i: any) => i.id === insumo.id);
      expect(oregano).toBeDefined();
      expect(oregano.quantidade).toBe("0");
      expect(oregano.custoMedio).toBe("0");
    });
  });

  describe("tipo e codigo", () => {
    async function tenant(slug: string) {
      return prismaTest.tenant.upsert({
        where: { slug },
        update: {},
        create: { slug, nome: slug, main_color: "#000", OnClose: false },
      });
    }

    it("cria com tipo e codigo válidos e persiste ambos", async () => {
      await tenant("test-estoque");
      const req: any = {
        params: { tenantSlug: "test-estoque" },
        body: {
          nome: "Refrigerante Lata",
          unidadeBase: "un",
          tipo: "REVENDA",
          codigo: "REF-001",
        },
      };
      const res = mockRes();
      await criarInsumo(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.tipo).toBe("REVENDA");
      expect(res.body.codigo).toBe("REF-001");

      // Lê de volta via listarInsumos para confirmar que persistiu no banco,
      // não apenas no objeto retornado pelo create.
      const listReq: any = { params: { tenantSlug: "test-estoque" } };
      const listRes = mockRes();
      await listarInsumos(listReq, listRes);
      const encontrado = listRes.body.find((i: any) => i.id === res.body.id);
      expect(encontrado).toBeDefined();
      expect(encontrado.tipo).toBe("REVENDA");
      expect(encontrado.codigo).toBe("REF-001");
    });

    it("recusa tipo inválido com 400 e mensagem citando os valores aceitos", async () => {
      await tenant("test-estoque");
      const req: any = {
        params: { tenantSlug: "test-estoque" },
        body: { nome: "Coisa", unidadeBase: "un", tipo: "NAO_EXISTE" },
      };
      const res = mockRes();
      await criarInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe(
        "tipo deve ser um de: MATERIA_PRIMA, PRODUZIDO, REVENDA"
      );
    });

    it("normaliza codigo só de espaços para NULL, não para string vazia", async () => {
      await tenant("test-estoque");
      const req: any = {
        params: { tenantSlug: "test-estoque" },
        body: { nome: "Farinha", unidadeBase: "g", codigo: "   " },
      };
      const res = mockRes();
      await criarInsumo(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.codigo).toBeNull();

      const salvo = await prismaTest.insumo.findUnique({
        where: { id: res.body.id },
      });
      expect(salvo?.codigo).toBeNull();
    });

    it("recusa dois insumos com o mesmo codigo no mesmo tenant com 409", async () => {
      await tenant("test-estoque");
      const req1: any = {
        params: { tenantSlug: "test-estoque" },
        body: { nome: "Insumo A", unidadeBase: "un", codigo: "DUP-1" },
      };
      const res1 = mockRes();
      await criarInsumo(req1, res1);
      expect(res1.statusCode).toBe(201);

      const req2: any = {
        params: { tenantSlug: "test-estoque" },
        body: { nome: "Insumo B", unidadeBase: "un", codigo: "DUP-1" },
      };
      const res2 = mockRes();
      await criarInsumo(req2, res2);

      expect(res2.statusCode).toBe(409);
      expect(res2.body.error).toBe("Já existe um insumo com esse código.");
    });

    it("permite o mesmo codigo em tenants diferentes", async () => {
      await tenant("test-estoque");
      await tenant("test-estoque-2");

      const req1: any = {
        params: { tenantSlug: "test-estoque" },
        body: { nome: "Insumo A", unidadeBase: "un", codigo: "COMPARTILHADO" },
      };
      const res1 = mockRes();
      await criarInsumo(req1, res1);

      const req2: any = {
        params: { tenantSlug: "test-estoque-2" },
        body: { nome: "Insumo A", unidadeBase: "un", codigo: "COMPARTILHADO" },
      };
      const res2 = mockRes();
      await criarInsumo(req2, res2);

      expect(res1.statusCode).toBe(201);
      expect(res2.statusCode).toBe(201);
      expect(res1.body.codigo).toBe("COMPARTILHADO");
      expect(res2.body.codigo).toBe("COMPARTILHADO");
    });

    it("atualizar apenas o nome não altera tipo nem codigo", async () => {
      const t = await tenant("test-estoque");
      const insumo = await prismaTest.insumo.create({
        data: {
          tenantId: t.id,
          nome: "Molho",
          unidadeBase: "ml",
          tipo: "PRODUZIDO",
          codigo: "MOL-1",
        },
      });

      const req: any = {
        params: { tenantSlug: "test-estoque", id: String(insumo.id) },
        body: { nome: "Molho Especial" },
      };
      const res = mockRes();
      await atualizarInsumo(req, res);

      expect(res.body.nome).toBe("Molho Especial");
      expect(res.body.tipo).toBe("PRODUZIDO");
      expect(res.body.codigo).toBe("MOL-1");

      const salvo = await prismaTest.insumo.findUnique({
        where: { id: insumo.id },
      });
      expect(salvo?.tipo).toBe("PRODUZIDO");
      expect(salvo?.codigo).toBe("MOL-1");
    });

    it("atualizar com codigo vazio limpa o campo para NULL", async () => {
      const t = await tenant("test-estoque");
      const insumo = await prismaTest.insumo.create({
        data: {
          tenantId: t.id,
          nome: "Suco",
          unidadeBase: "un",
          codigo: "SUC-1",
        },
      });

      const req: any = {
        params: { tenantSlug: "test-estoque", id: String(insumo.id) },
        body: { codigo: "" },
      };
      const res = mockRes();
      await atualizarInsumo(req, res);

      expect(res.body.codigo).toBeNull();

      const salvo = await prismaTest.insumo.findUnique({
        where: { id: insumo.id },
      });
      expect(salvo?.codigo).toBeNull();
    });
  });

  /**
   * "1 fatia = 25 g". A cozinha pensa em fatias e o estoque guarda gramas;
   * sem este par gravado, a receita do hamburguer dizia "1" de mussarela em
   * gramas quando se queria 1 fatia — um erro de fator 25 que ninguem via.
   */
  describe("equivalencia de consumo", () => {
    const slug = "test-equiv";

    async function tenant() {
      return prismaTest.tenant.upsert({
        where: { slug }, update: {},
        create: { slug, nome: "T", main_color: "#000", OnClose: false },
      });
    }

    const req = (body: any, id?: number) =>
      ({ params: { tenantSlug: slug, ...(id ? { id: String(id) } : {}) }, body }) as any;

    it("grava o par e devolve na listagem", async () => {
      await tenant();
      const criar = mockRes();
      await criarInsumo(
        req({
          nome: "Mussarela", unidadeBase: "g",
          equivalenciaNome: "fatia", equivalenciaQuantidade: "25",
        }),
        criar
      );
      expect(criar.statusCode).toBe(201);

      const lista = mockRes();
      await listarInsumos(req({}), lista);
      const linha = lista.body.find((i: any) => i.nome === "Mussarela");
      expect(linha.equivalenciaNome).toBe("fatia");
      expect(linha.equivalenciaQuantidade).toBe("25");
    });

    it("sem equivalencia os dois campos vem nulos, nao zero", async () => {
      await tenant();
      const criar = mockRes();
      await criarInsumo(req({ nome: "Sal", unidadeBase: "g" }), criar);
      expect(criar.statusCode).toBe(201);

      const lista = mockRes();
      await listarInsumos(req({}), lista);
      const linha = lista.body.find((i: any) => i.nome === "Sal");
      expect(linha.equivalenciaNome).toBeNull();
      expect(linha.equivalenciaQuantidade).toBeNull();
    });

    /** Meio-dado: a tela nao teria como exibir nem converter. */
    it("recusa nome sem quantidade e quantidade sem nome", async () => {
      await tenant();
      const soNome = mockRes();
      await criarInsumo(
        req({ nome: "A", unidadeBase: "g", equivalenciaNome: "fatia" }),
        soNome
      );
      expect(soNome.statusCode).toBe(400);

      const soQtd = mockRes();
      await criarInsumo(
        req({ nome: "B", unidadeBase: "g", equivalenciaQuantidade: "25" }),
        soQtd
      );
      expect(soQtd.statusCode).toBe(400);
    });

    /** Zero faria a conversao dividir por zero na tela. */
    it("recusa quantidade zero ou negativa", async () => {
      await tenant();
      for (const q of ["0", "-5"]) {
        const res = mockRes();
        await criarInsumo(
          req({ nome: `C${q}`, unidadeBase: "g",
                equivalenciaNome: "fatia", equivalenciaQuantidade: q }),
          res
        );
        expect(res.statusCode).toBe(400);
      }
    });

    it("atualiza so a quantidade mantendo o nome ja gravado", async () => {
      const t = await tenant();
      const insumo = await prismaTest.insumo.create({
        data: {
          tenantId: t.id, nome: "Mussarela Peca", unidadeBase: "g",
          equivalenciaNome: "fatia",
          equivalenciaQuantidade: new Prisma.Decimal("25"),
        },
      });

      const res = mockRes();
      await atualizarInsumo(req({ equivalenciaQuantidade: "30" }, insumo.id), res);
      expect(res.statusCode).toBeUndefined();

      const depois = await prismaTest.insumo.findUnique({ where: { id: insumo.id } });
      expect(depois?.equivalenciaNome).toBe("fatia");
      expect(depois?.equivalenciaQuantidade?.toString()).toBe("30");
    });

    /**
     * Apagar so o nome deixaria uma quantidade orfa que o banco recusa. O
     * erro tem de vir da validacao, com texto que a tela sabe mostrar, e nao
     * da constraint em forma de stack trace.
     */
    it("recusa apagar so um lado do par", async () => {
      const t = await tenant();
      const insumo = await prismaTest.insumo.create({
        data: {
          tenantId: t.id, nome: "Queijo Peca", unidadeBase: "g",
          equivalenciaNome: "fatia",
          equivalenciaQuantidade: new Prisma.Decimal("25"),
        },
      });

      const res = mockRes();
      await atualizarInsumo(req({ equivalenciaNome: "" }, insumo.id), res);
      expect(res.statusCode).toBe(400);

      const depois = await prismaTest.insumo.findUnique({ where: { id: insumo.id } });
      expect(depois?.equivalenciaNome).toBe("fatia");
    });

    it("apaga a equivalencia quando os dois vem vazios", async () => {
      const t = await tenant();
      const insumo = await prismaTest.insumo.create({
        data: {
          tenantId: t.id, nome: "Presunto", unidadeBase: "g",
          equivalenciaNome: "fatia",
          equivalenciaQuantidade: new Prisma.Decimal("25"),
        },
      });

      const res = mockRes();
      await atualizarInsumo(
        req({ equivalenciaNome: "", equivalenciaQuantidade: "" }, insumo.id),
        res
      );

      const depois = await prismaTest.insumo.findUnique({ where: { id: insumo.id } });
      expect(depois?.equivalenciaNome).toBeNull();
      expect(depois?.equivalenciaQuantidade).toBeNull();
    });
  });

  /**
   * Insumo de revenda (refrigerante, cerveja) e um item que entra e sai igual.
   * Cadastra-lo exigia criar o insumo, criar o produto e ligar os dois por uma
   * ficha de 1 un — tres passos para um unico fato, e esquecer o terceiro
   * deixava o produto vendendo sem baixar estoque.
   */
  describe("revenda cria o produto do cardapio", () => {
    const slug = "test-revenda";

    async function cenario() {
      const t = await prismaTest.tenant.upsert({
        where: { slug }, update: {},
        create: { slug, nome: "T", main_color: "#000", OnClose: false },
      });
      await prismaTest.product.deleteMany({ where: { id_tenant: t.id } });
      const categoria = await prismaTest.category.create({
        data: { id_tenant: t.id, nome: "Bebidas" },
      });
      return { t, categoria };
    }

    const req = (body: any) => ({ params: { tenantSlug: slug }, body }) as any;

    it("cria insumo, produto e ficha de 1 unidade numa so chamada", async () => {
      const { categoria } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({
          nome: "Coca-Cola Lata", unidadeBase: "un", tipo: "REVENDA",
          venda: { modo: "criar", categoryId: categoria.id, preco: "7.50" },
        }),
        res
      );

      expect(res.statusCode).toBe(201);
      expect(res.body.produtoCriado).toMatchObject({ nome: "Coca-Cola Lata", preco: 7.5 });

      const produto = await prismaTest.product.findUnique({
        where: { id: res.body.produtoCriado.id },
        include: { fichaTecnica: { include: { itens: true } } },
      });
      expect(produto?.id_category).toBe(categoria.id);
      expect(produto?.fichaTecnica?.itens).toHaveLength(1);
      expect(produto?.fichaTecnica?.itens[0].insumoId).toBe(res.body.id);
      expect(produto?.fichaTecnica?.itens[0].quantidade.toString()).toBe("1");
    });

    /**
     * O cardapio publico filtra por ativo E disponivel. Nascer disponivel
     * poria no ar um item com saldo zero; a primeira entrada liga sozinha.
     */
    it("o produto nasce ativo mas indisponivel, porque o estoque e zero", async () => {
      const { categoria } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({
          nome: "Agua 500ml", unidadeBase: "un", tipo: "REVENDA",
          venda: { modo: "criar", categoryId: categoria.id, preco: "4" },
        }),
        res
      );

      const produto = await prismaTest.product.findUnique({
        where: { id: res.body.produtoCriado.id },
      });
      expect(produto?.ativo).toBe(true);
      expect(produto?.disponivel).toBe(false);
    });

    it("sem o bloco de venda nada de produto e criado", async () => {
      const { t } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({ nome: "Guarana Lata", unidadeBase: "un", tipo: "REVENDA" }),
        res
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.produtoCriado).toBeNull();
      expect(await prismaTest.product.count({ where: { id_tenant: t.id } })).toBe(0);
    });

    /** Campo em branco virando R$ 0,00 e o acidente; zero digitado nao e. */
    it("recusa preco ausente ou nao numerico", async () => {
      const { categoria } = await cenario();
      for (const preco of ["", "abc", "-1"]) {
        const res = mockRes();
        await criarInsumo(
          req({ nome: `X${preco}`, unidadeBase: "un", tipo: "REVENDA",
                venda: { modo: "criar", categoryId: categoria.id, preco } }),
          res
        );
        expect(res.statusCode).toBe(400);
      }
    });

    /** Brinde e cortesia sao precos reais: zero DIGITADO vale. */
    it("aceita preco zero", async () => {
      const { categoria } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({ nome: "Brinde da Casa", unidadeBase: "un", tipo: "REVENDA",
              venda: { modo: "criar", categoryId: categoria.id, preco: "0" } }),
        res
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.produtoCriado.preco).toBe(0);
    });

    it("aceita preco com virgula", async () => {
      const { categoria } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({ nome: "Suco", unidadeBase: "un", tipo: "REVENDA",
              venda: { modo: "criar", categoryId: categoria.id, preco: "9,90" } }),
        res
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.produtoCriado.preco).toBe(9.9);
    });

    it("recusa categoria de outra loja", async () => {
      await cenario();
      const outro = await prismaTest.tenant.upsert({
        where: { slug: "test-revenda-outro" }, update: {},
        create: { slug: "test-revenda-outro", nome: "O", main_color: "#000", OnClose: false },
      });
      const alheia = await prismaTest.category.create({
        data: { id_tenant: outro.id, nome: "Alheia" },
      });

      const res = mockRes();
      await criarInsumo(
        req({ nome: "Invasor", unidadeBase: "un", tipo: "REVENDA",
              venda: { modo: "criar", categoryId: alheia.id, preco: "5" } }),
        res
      );
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Categoria inexistente ou de outra loja.");
    });

    /** Materia-prima nao e item de cardapio: farinha nao se vende em pacote. */
    it("recusa o bloco de venda em insumo que nao e revenda", async () => {
      const { categoria } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({ nome: "Farinha", unidadeBase: "g", tipo: "MATERIA_PRIMA",
              venda: { modo: "criar", categoryId: categoria.id, preco: "5" } }),
        res
      );
      expect(res.statusCode).toBe(400);
    });

    /** Tudo junto ou nada: um produto sem ficha venderia sem baixar estoque. */
    it("nome repetido nao deixa produto orfao para tras", async () => {
      const { t, categoria } = await cenario();
      await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Cerveja", unidadeBase: "un", tipo: "REVENDA" },
      });

      const res = mockRes();
      await criarInsumo(
        req({ nome: "Cerveja", unidadeBase: "un", tipo: "REVENDA",
              venda: { modo: "criar", categoryId: categoria.id, preco: "12" } }),
        res
      );

      expect(res.statusCode).toBe(409);
      expect(await prismaTest.product.count({ where: { id_tenant: t.id } })).toBe(0);
    });
  });

  /**
   * Preco de custo informado a mao: OPCIONAL. Existe para a lacuna de quem
   * ainda nao registrou compra — sem lote, o custo medio e zero e nenhuma
   * tela de custo consegue responder nada.
   */
  describe("custo informado", () => {
    const slug = "test-custo-inf";
    const req = (body: any, id?: number) =>
      ({ params: { tenantSlug: slug, ...(id ? { id: String(id) } : {}) }, body }) as any;

    async function tenant() {
      return prismaTest.tenant.upsert({
        where: { slug }, update: {},
        create: { slug, nome: "T", main_color: "#000", OnClose: false },
      });
    }

    it("grava e devolve na listagem", async () => {
      await tenant();
      const res = mockRes();
      await criarInsumo(
        req({ nome: "Patinho", unidadeBase: "g", custoInformado: "0.04" }),
        res
      );
      expect(res.statusCode).toBe(201);

      const lista = mockRes();
      await listarInsumos(req({}), lista);
      expect(lista.body.find((i: any) => i.nome === "Patinho").custoInformado).toBe("0.04");
    });

    /** O pedido era explicito: nao pode ser obrigatorio. */
    it("criar sem informar o custo continua funcionando", async () => {
      await tenant();
      const res = mockRes();
      await criarInsumo(req({ nome: "Sal Grosso", unidadeBase: "g" }), res);
      expect(res.statusCode).toBe(201);

      const lista = mockRes();
      await listarInsumos(req({}), lista);
      expect(lista.body.find((i: any) => i.nome === "Sal Grosso").custoInformado).toBeNull();
    });

    it("aceita virgula", async () => {
      await tenant();
      const res = mockRes();
      await criarInsumo(
        req({ nome: "Bacon Fatiado", unidadeBase: "g", custoInformado: "0,035" }),
        res
      );
      expect(res.statusCode).toBe(201);

      const lista = mockRes();
      await listarInsumos(req({}), lista);
      expect(lista.body.find((i: any) => i.nome === "Bacon Fatiado").custoInformado).toBe("0.035");
    });

    /**
     * Zero nao e "nao sei": gravado, faria o custo do produto parecer menor
     * do que e. Quem nao sabe deixa vazio, que vira null.
     */
    it("recusa zero e negativo, mas aceita vazio como 'nao sei'", async () => {
      const t = await tenant();
      for (const v of ["0", "-1"]) {
        const res = mockRes();
        await criarInsumo(
          req({ nome: `Z${v}`, unidadeBase: "g", custoInformado: v }),
          res
        );
        expect(res.statusCode).toBe(400);
      }

      const vazio = mockRes();
      await criarInsumo(
        req({ nome: "Vazio", unidadeBase: "g", custoInformado: "" }),
        vazio
      );
      expect(vazio.statusCode).toBe(201);
      const gravado = await prismaTest.insumo.findFirst({
        where: { tenantId: t.id, nome: "Vazio" },
      });
      expect(gravado?.custoInformado).toBeNull();
    });

    it("apaga o custo quando vem vazio no update", async () => {
      const t = await tenant();
      const insumo = await prismaTest.insumo.create({
        data: {
          tenantId: t.id, nome: "Queijo Prato", unidadeBase: "g",
          custoInformado: new Prisma.Decimal("0.05"),
        },
      });

      const res = mockRes();
      await atualizarInsumo(req({ custoInformado: "" }, insumo.id), res);

      const depois = await prismaTest.insumo.findUnique({ where: { id: insumo.id } });
      expect(depois?.custoInformado).toBeNull();
    });

    it("update sem o campo nao mexe no que estava gravado", async () => {
      const t = await tenant();
      const insumo = await prismaTest.insumo.create({
        data: {
          tenantId: t.id, nome: "Presunto Cozido", unidadeBase: "g",
          custoInformado: new Prisma.Decimal("0.05"),
        },
      });

      const res = mockRes();
      await atualizarInsumo(req({ nome: "Presunto" }, insumo.id), res);

      const depois = await prismaTest.insumo.findUnique({ where: { id: insumo.id } });
      expect(depois?.custoInformado?.toString()).toBe("0.05");
    });
  });

  /**
   * O refrigerante costuma JA estar no cardapio quando alguem resolve
   * controlar o estoque dele. Criar um segundo produto com o mesmo nome
   * deixaria dois itens iguais para o cliente escolher.
   */
  describe("revenda vinculada a produto existente", () => {
    const slug = "test-vincular";
    const req = (body: any) => ({ params: { tenantSlug: slug }, body }) as any;

    async function cenario() {
      const t = await prismaTest.tenant.upsert({
        where: { slug }, update: {},
        create: { slug, nome: "T", main_color: "#000", OnClose: false },
      });
      await prismaTest.product.deleteMany({ where: { id_tenant: t.id } });
      const categoria = await prismaTest.category.create({
        data: { id_tenant: t.id, nome: "Bebidas" },
      });
      const produto = await prismaTest.product.create({
        data: {
          id_tenant: t.id, id_category: categoria.id,
          nome: "Coca-Cola Lata", preco: 8,
        },
      });
      return { t, categoria, produto };
    }

    it("liga o insumo ao produto existente sem criar outro", async () => {
      const { t, produto } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({
          nome: "Coca-Cola Lata", unidadeBase: "un", tipo: "REVENDA",
          venda: { modo: "vincular", productId: produto.id },
        }),
        res
      );

      expect(res.statusCode).toBe(201);
      expect(res.body.produtoCriado).toMatchObject({ id: produto.id, vinculado: true });
      expect(await prismaTest.product.count({ where: { id_tenant: t.id } })).toBe(1);

      const ficha = await prismaTest.fichaTecnica.findFirst({
        where: { productId: produto.id },
        include: { itens: true },
      });
      expect(ficha?.itens).toHaveLength(1);
      expect(ficha?.itens[0].insumoId).toBe(res.body.id);
      expect(ficha?.itens[0].quantidade.toString()).toBe("1");
    });

    /** Sobrescrever apagaria a composicao que alguem montou a mao. */
    it("recusa vincular a produto que ja tem composicao", async () => {
      const { t, produto } = await cenario();
      const outro = await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Outro", unidadeBase: "un" },
      });
      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id, productId: produto.id,
          itens: { create: [{ insumoId: outro.id, quantidade: new Prisma.Decimal(1) }] },
        },
      });

      const res = mockRes();
      await criarInsumo(
        req({
          nome: "Coca Nova", unidadeBase: "un", tipo: "REVENDA",
          venda: { modo: "vincular", productId: produto.id },
        }),
        res
      );

      expect(res.statusCode).toBe(409);
      expect(
        await prismaTest.insumo.count({ where: { tenantId: t.id, nome: "Coca Nova" } })
      ).toBe(0);
    });

    it("recusa vincular a produto de outra loja", async () => {
      await cenario();
      const outroTenant = await prismaTest.tenant.upsert({
        where: { slug: slug + "-outro" }, update: {},
        create: { slug: slug + "-outro", nome: "O", main_color: "#000", OnClose: false },
      });
      const cat = await prismaTest.category.create({
        data: { id_tenant: outroTenant.id, nome: "C" },
      });
      const alheio = await prismaTest.product.create({
        data: { id_tenant: outroTenant.id, id_category: cat.id, nome: "Alheio", preco: 5 },
      });

      const res = mockRes();
      await criarInsumo(
        req({
          nome: "Invasor", unidadeBase: "un", tipo: "REVENDA",
          venda: { modo: "vincular", productId: alheio.id },
        }),
        res
      );
      expect(res.statusCode).toBe(400);
    });

    it("recusa vincular sem productId", async () => {
      await cenario();
      const res = mockRes();
      await criarInsumo(
        req({
          nome: "X", unidadeBase: "un", tipo: "REVENDA",
          venda: { modo: "vincular" },
        }),
        res
      );
      expect(res.statusCode).toBe(400);
    });
  });

  /** O numero sozinho nao diz 12 do que: o nome torna o fator legivel. */
  describe("nome da embalagem", () => {
    const slug = "test-embalagem";
    const req = (body: any) => ({ params: { tenantSlug: slug }, body }) as any;

    it("grava aparado, devolve na listagem e aceita vazio", async () => {
      await prismaTest.tenant.upsert({
        where: { slug }, update: {},
        create: { slug, nome: "T", main_color: "#000", OnClose: false },
      });

      const criar = mockRes();
      await criarInsumo(
        req({
          nome: "Refrigerante", unidadeBase: "un",
          embalagemNome: "  engradado  ", fatorConversaoPadrao: "12",
        }),
        criar
      );
      expect(criar.statusCode).toBe(201);

      const lista = mockRes();
      await listarInsumos(req({}), lista);
      const linha = lista.body.find((i: any) => i.nome === "Refrigerante");
      expect(linha.embalagemNome).toBe("engradado");
      expect(linha.fatorConversaoPadrao).toBe("12");

      const semNome = mockRes();
      await criarInsumo(
        req({ nome: "Sem Nome", unidadeBase: "g", embalagemNome: "" }),
        semNome
      );
      expect(semNome.statusCode).toBe(201);

      const l2 = mockRes();
      await listarInsumos(req({}), l2);
      expect(l2.body.find((i: any) => i.nome === "Sem Nome").embalagemNome).toBeNull();
    });
  });

  /**
   * "Blend Especial" sai de "Blend Normal" trocando uma carne. O formulario
   * leva nome, medida e classificacao; a RECEITA, que e o trabalho de
   * verdade, so vem se o servidor copiar.
   */
  describe("duplicar insumo", () => {
    const slug = "test-dup-insumo";
    const req = (body: any) => ({ params: { tenantSlug: slug }, body }) as any;

    async function cenario() {
      const t = await prismaTest.tenant.upsert({
        where: { slug }, update: {},
        create: { slug, nome: "T", main_color: "#000", OnClose: false },
      });
      const patinho = await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Patinho", unidadeBase: "g" },
      });
      const costela = await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Costela", unidadeBase: "g" },
      });
      const blend = await prismaTest.insumo.create({
        data: {
          tenantId: t.id, nome: "Blend Normal", unidadeBase: "un",
          tipo: "PRODUZIDO", estoqueMinimo: new Prisma.Decimal(10),
        },
      });
      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id, insumoId: blend.id,
          rendimento: new Prisma.Decimal(120),
          itens: {
            create: [
              { insumoId: patinho.id, quantidade: new Prisma.Decimal(90) },
              { insumoId: costela.id, quantidade: new Prisma.Decimal(30) },
            ],
          },
        },
      });
      return { t, blend, patinho, costela };
    }

    it("copia a receita com rendimento e quantidades", async () => {
      const { blend, patinho, costela } = await cenario();
      const res = mockRes();
      await criarInsumo(
        req({
          nome: "Blend Especial", unidadeBase: "un", tipo: "PRODUZIDO",
          duplicarDe: String(blend.id),
        }),
        res
      );

      expect(res.statusCode).toBe(201);
      const ficha = await prismaTest.fichaTecnica.findFirst({
        where: { insumoId: res.body.id },
        include: { itens: true },
      });
      expect(ficha?.rendimento.toString()).toBe("120");
      expect(ficha?.itens).toHaveLength(2);
      const porInsumo = new Map(
        ficha!.itens.map((i) => [i.insumoId, i.quantidade.toString()])
      );
      expect(porInsumo.get(patinho.id)).toBe("90");
      expect(porInsumo.get(costela.id)).toBe("30");
    });

    /** E uma COPIA: a receita da origem nao pode sair do lugar. */
    it("a receita da origem continua intacta", async () => {
      const { blend } = await cenario();
      await criarInsumo(
        req({
          nome: "Blend Especial", unidadeBase: "un", tipo: "PRODUZIDO",
          duplicarDe: String(blend.id),
        }),
        mockRes()
      );

      const daOrigem = await prismaTest.fichaTecnica.findFirst({
        where: { insumoId: blend.id },
        include: { itens: true },
      });
      expect(daOrigem?.itens).toHaveLength(2);
      expect(daOrigem?.rendimento.toString()).toBe("120");
    });

    it("origem sem receita gera insumo sem ficha, e isso nao e erro", async () => {
      const { t } = await cenario();
      const simples = await prismaTest.insumo.create({
        data: { tenantId: t.id, nome: "Sal", unidadeBase: "g" },
      });

      const res = mockRes();
      await criarInsumo(
        req({ nome: "Sal Grosso", unidadeBase: "g", duplicarDe: String(simples.id) }),
        res
      );

      expect(res.statusCode).toBe(201);
      expect(
        await prismaTest.fichaTecnica.findFirst({ where: { insumoId: res.body.id } })
      ).toBeNull();
    });

    it("recusa duplicar insumo de outra loja", async () => {
      await cenario();
      const outro = await prismaTest.tenant.upsert({
        where: { slug: slug + "-outro" }, update: {},
        create: { slug: slug + "-outro", nome: "O", main_color: "#000", OnClose: false },
      });
      const alheio = await prismaTest.insumo.create({
        data: { tenantId: outro.id, nome: "Segredo", unidadeBase: "g" },
      });

      const res = mockRes();
      await criarInsumo(
        req({ nome: "Roubado", unidadeBase: "g", duplicarDe: String(alheio.id) }),
        res
      );
      expect(res.statusCode).toBe(404);
      expect(
        await prismaTest.insumo.count({ where: { nome: "Roubado" } })
      ).toBe(0);
    });

    it("recusa duplicarDe que nao e numero", async () => {
      await cenario();
      const res = mockRes();
      await criarInsumo(
        req({ nome: "X", unidadeBase: "g", duplicarDe: "abc" }),
        res
      );
      expect(res.statusCode).toBe(400);
    });

    it("sem duplicarDe segue criando do zero", async () => {
      await cenario();
      const res = mockRes();
      await criarInsumo(req({ nome: "Zero", unidadeBase: "g" }), res);
      expect(res.statusCode).toBe(201);
      expect(
        await prismaTest.fichaTecnica.findFirst({ where: { insumoId: res.body.id } })
      ).toBeNull();
    });
  });
});

describe("categoria do insumo", () => {
  beforeEach(async () => { await limparEstoque(); });

  const slug = "test-estoque";
  const req = (body: any, id?: number) =>
    ({ params: { tenantSlug: slug, ...(id ? { id: String(id) } : {}) }, body }) as any;

  async function tenant() {
    return prismaTest.tenant.upsert({
      where: { slug }, update: {},
      create: { slug, nome: "T", main_color: "#000", OnClose: false },
    });
  }

  describe("leitura", () => {
    it("guarda o nome como foi escrito, aparado", () => {
      expect(lerCategoria("Carnes")).toEqual({ ok: true, valor: "Carnes" });
      expect(lerCategoria("  Molhos  ")).toEqual({ ok: true, valor: "Molhos" });
    });

    it("colapsa espacos: dedo pesado nao cria categoria nova", () => {
      expect(lerCategoria("Carnes  frias")).toEqual({
        ok: true, valor: "Carnes frias",
      });
    });

    it("ACEITA O QUE A LOJA INVENTAR: a lista e sugestao, nao cerca", () => {
      expect(lerCategoria("Molhos artesanais")).toEqual({
        ok: true, valor: "Molhos artesanais",
      });
      expect(lerCategoria("Massas")).toEqual({ ok: true, valor: "Massas" });
    });

    it("ausente e vazio viram null: sem categoria e um estado legitimo", () => {
      expect(lerCategoria(undefined)).toEqual({ ok: true, valor: null });
      expect(lerCategoria(null)).toEqual({ ok: true, valor: null });
      expect(lerCategoria("   ")).toEqual({ ok: true, valor: null });
    });

    it("recusa o que nao e texto, o longo demais e o caractere de controle", () => {
      expect(lerCategoria(7).ok).toBe(false);
      expect(lerCategoria("x".repeat(MAX_CATEGORIA + 1)).ok).toBe(false);
      expect(lerCategoria("x".repeat(MAX_CATEGORIA)).ok).toBe(true);
      expect(lerCategoria("Car nes").ok).toBe(false);
    });
  });

  describe("grafia que ja existe", () => {
    it("compara sem acento e sem caixa", () => {
      expect(chaveDaCategoria("Hortifruti")).toBe(chaveDaCategoria("HORTIFRUTI"));
      expect(chaveDaCategoria("Hortifruti")).toBe(chaveDaCategoria("Hortifruti"));
      expect(chaveDaCategoria("Laticinios")).toBe(chaveDaCategoria("laticinios"));
    });

    it("A PRIMEIRA GRAFIA FICA: quem digita 'carnes' entra em 'Carnes'", () => {
      expect(reusarGrafia("carnes", ["Carnes", "Bebidas"])).toBe("Carnes");
      expect(reusarGrafia("CARNES", ["Carnes"])).toBe("Carnes");
    });

    it("nome novo de verdade entra como foi escrito", () => {
      expect(reusarGrafia("Molhos", ["Carnes"])).toBe("Molhos");
    });

    it("lista vazia nao tem o que reusar", () => {
      expect(reusarGrafia("Carnes", [])).toBe("Carnes");
      expect(reusarGrafia("Carnes", [null])).toBe("Carnes");
    });
  });

  it("grava na criacao e devolve na listagem", async () => {
    await tenant();
    const res = mockRes();
    await criarInsumo(
      req({ nome: "Acem", unidadeBase: "g", categoria: "Carnes" }), res);
    expect(res.statusCode).toBe(201);

    const lista = mockRes();
    await listarInsumos(req({}), lista);
    expect(lista.body[0].categoria).toBe("Carnes");
  });

  it("insumo criado sem categoria fica nulo, nao em Outros", async () => {
    await tenant();
    const res = mockRes();
    await criarInsumo(req({ nome: "Sem especie", unidadeBase: "g" }), res);
    const lista = mockRes();
    await listarInsumos(req({}), lista);
    // "Outros" e uma decisao; nulo e a ausencia dela.
    expect(lista.body[0].categoria).toBeNull();
  });

  it("recusa categoria longa demais na criacao", async () => {
    await tenant();
    const res = mockRes();
    await criarInsumo(
      req({ nome: "X", unidadeBase: "g", categoria: "y".repeat(80) }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/categoria/i);
  });

  it("CATEGORIA NOVA DA LOJA e aceita e vira opcao para a proxima", async () => {
    const t = await tenant();
    await criarInsumo(
      req({ nome: "Molho barbecue", unidadeBase: "ml", categoria: "Molhos" }),
      mockRes());
    expect(
      (await prismaTest.insumo.findFirstOrThrow({ where: { nome: "Molho barbecue" } }))
        .categoria
    ).toBe("Molhos");

    // E a segunda, digitada em outra caixa, cai na mesma categoria.
    await criarInsumo(
      req({ nome: "Molho alho", unidadeBase: "ml", categoria: "molhos" }),
      mockRes());
    expect(
      (await prismaTest.insumo.findFirstOrThrow({ where: { nome: "Molho alho" } }))
        .categoria
    ).toBe("Molhos");

    const distintas = await prismaTest.insumo.findMany({
      where: { tenantId: t.id, categoria: { not: null } },
      select: { categoria: true }, distinct: ["categoria"],
    });
    expect(distintas).toHaveLength(1);
  });

  it("edita a categoria", async () => {
    const t = await tenant();
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: t.id, nome: "Alface", unidadeBase: "un" },
    });
    const res = mockRes();
    await atualizarInsumo(req({ categoria: "Hortifruti" }, insumo.id), res);
    expect(res.statusCode).not.toBe(400);
    expect(
      (await prismaTest.insumo.findUniqueOrThrow({ where: { id: insumo.id } })).categoria
    ).toBe("Hortifruti");
  });

  it("categoria ausente no corpo NAO apaga a gravada", async () => {
    const t = await tenant();
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: t.id, nome: "Bacon", unidadeBase: "g", categoria: "Carnes" },
    });
    await atualizarInsumo(req({ nome: "Bacon em manta" }, insumo.id), mockRes());
    expect(
      (await prismaTest.insumo.findUniqueOrThrow({ where: { id: insumo.id } })).categoria
    ).toBe("Carnes");
  });

  it("categoria null LIMPA: da para voltar a sem categoria", async () => {
    const t = await tenant();
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: t.id, nome: "Sal", unidadeBase: "g", categoria: "Mercearia" },
    });
    await atualizarInsumo(req({ categoria: null }, insumo.id), mockRes());
    expect(
      (await prismaTest.insumo.findUniqueOrThrow({ where: { id: insumo.id } })).categoria
    ).toBeNull();
  });
});
