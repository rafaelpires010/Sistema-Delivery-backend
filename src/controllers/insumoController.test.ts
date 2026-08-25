import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { UNIDADES_VALIDAS, validarUnidade, atualizarInsumo } from "./insumoController";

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
});
