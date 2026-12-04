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

const SLUG = "test-destaque-compl";

async function tenant() {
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

describe("destaque do grupo de complementos", () => {
  beforeEach(async () => {
    await tenant();
  });

  /** Vitrine e opt-in: grupo existente e novo sem escolha seguem como lista. */
  it("nasce false quando ninguem manda nada", async () => {
    const res = mockRes();
    await createComplementsGroup(req({ nome: "Adicionais" }), res);
    expect(res.statusCode).toBe(201);
    expect(res.body.destaque).toBe(false);
  });

  it("grava true quando mandado", async () => {
    const res = mockRes();
    await createComplementsGroup(req({ nome: "Bebidas", destaque: true }), res);
    expect(res.statusCode).toBe(201);
    expect(res.body.destaque).toBe(true);
  });

  /** Formulario multipart transforma booleano em string. */
  it("aceita a string 'true' do formulario", async () => {
    const res = mockRes();
    await createComplementsGroup(req({ nome: "Bebidas", destaque: "true" }), res);
    expect(res.body.destaque).toBe(true);
  });

  it("desliga no update", async () => {
    const t = await tenant();
    const grupo = await prismaTest.complements.create({
      data: { id_tenant: t.id, nome: "Bebidas", destaque: true },
    });

    await updateComplementsGroup(req({ destaque: false }, grupo.id), mockRes());

    const depois = await prismaTest.complements.findUnique({
      where: { id: grupo.id },
    });
    expect(depois?.destaque).toBe(false);
  });

  /** Ausente nao mexe: salvar so o nome nao pode tirar o grupo da vitrine. */
  it("update sem a chave nao mexe no valor", async () => {
    const t = await tenant();
    const grupo = await prismaTest.complements.create({
      data: { id_tenant: t.id, nome: "Bebidas", destaque: true },
    });

    await updateComplementsGroup(req({ nome: "Bebidas geladas" }, grupo.id), mockRes());

    const depois = await prismaTest.complements.findUnique({
      where: { id: grupo.id },
    });
    expect(depois?.nome).toBe("Bebidas geladas");
    expect(depois?.destaque).toBe(true);
  });
});
