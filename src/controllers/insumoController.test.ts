import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import {
  UNIDADES_VALIDAS,
  validarUnidade,
  criarInsumo,
  atualizarInsumo,
  listarInsumos,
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
});
