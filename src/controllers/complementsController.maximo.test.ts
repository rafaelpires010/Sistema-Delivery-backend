import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import {
  createComplementsGroup,
  updateComplementsGroup,
} from "./complementsController";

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

const SLUG = "test-maximo-compl";

async function limpar() {
  const t = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: t.id } });
  return t;
}

const req = (body: any, id?: number) =>
  ({
    params: { tenantSlug: SLUG, ...(id ? { groupId: String(id) } : {}) },
    body,
  }) as any;

async function grupoComMax(max: number) {
  const t = await limpar();
  return prismaTest.complements.create({
    data: { nome: "G", min_escolha: 0, max_escolha: max, id_tenant: t.id },
  });
}

/**
 * A guarda e so de ESCRITA: a leitura (validarEscolhas) continua tratando
 * dado velho e ruim como "sem teto". Aqui impedimos que entre dado novo ruim.
 */
describe("max_escolha: a escrita recusa o que nao e inteiro maior que zero", () => {
  beforeEach(async () => {
    await limpar();
  });

  for (const ruim of [0, -1, -7, 1.5, "abc", "2abc", "0", "-3", null, ""]) {
    it(`update recusa ${JSON.stringify(ruim)} com 400 e nao grava`, async () => {
      const g = await grupoComMax(3);
      const res = mockRes();
      await updateComplementsGroup(req({ max_escolha: ruim }, g.id), res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/max_escolha|m[aá]ximo/i);
      const depois = await prismaTest.complements.findUnique({ where: { id: g.id } });
      expect(depois!.max_escolha).toBe(3);
    });
  }

  for (const ruim of [0, -1, 1.5, "abc", "-3", "0"]) {
    it(`create recusa ${JSON.stringify(ruim)} com 400 e nao cria`, async () => {
      const res = mockRes();
      await createComplementsGroup(req({ nome: "Novo", max_escolha: ruim }), res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/max_escolha|m[aá]ximo/i);
      const t = await limpar();
      expect(await prismaTest.complements.count({ where: { id_tenant: t.id } })).toBe(0);
    });
  }

  it("update aceita inteiro positivo, inclusive como string", async () => {
    const g = await grupoComMax(3);
    const res = mockRes();
    await updateComplementsGroup(req({ max_escolha: "5" }, g.id), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.max_escolha).toBe(5);
  });

  it("update sem max_escolha nao mexe no maximo (ausente nao e invalido)", async () => {
    const g = await grupoComMax(3);
    const res = mockRes();
    await updateComplementsGroup(req({ nome: "Outro nome" }, g.id), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.max_escolha).toBe(3);
  });

  it("update mesmo com max_escolha ruim em grupo que ja estava ruim: recusa (nao agrava)", async () => {
    const g = await grupoComMax(-1);
    const res = mockRes();
    await updateComplementsGroup(req({ nome: "x", max_escolha: -1 }, g.id), res);
    expect(res.statusCode).toBe(400);
  });

  it("create aceita inteiro positivo e mantem o padrao 1 quando ausente", async () => {
    const a = mockRes();
    await createComplementsGroup(req({ nome: "A", max_escolha: 4 }), a);
    expect(a.statusCode).toBe(201);
    expect(a.body.max_escolha).toBe(4);

    const b = mockRes();
    await createComplementsGroup(req({ nome: "B" }), b);
    expect(b.statusCode).toBe(201);
    expect(b.body.max_escolha).toBe(1);
  });

  // Formulario que manda o campo vazio nao e "valor ruim": e "nao informei".
  for (const vazio of [null, "", undefined]) {
    it(`create com max_escolha ${JSON.stringify(vazio) ?? "undefined"} usa o padrao 1`, async () => {
      const res = mockRes();
      await createComplementsGroup(req({ nome: "V", max_escolha: vazio }), res);
      expect(res.statusCode).toBe(201);
      expect(res.body.max_escolha).toBe(1);
    });
  }
});
