import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { UNIDADES_VALIDAS, validarUnidade, atualizarInsumo, listarInsumos } from "./insumoController";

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
});
