import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import { exigirMembroDoTenant } from "./tenantMembership";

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

async function montarUsuario(email: string) {
  return prismaTest.user.upsert({
    where: { email },
    update: {},
    create: { nome: "U", telefone: "0", email, senha: "x" },
  });
}

describe("exigirMembroDoTenant", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("recusa com 403 um usuário que não pertence ao tenant da URL", async () => {
    const t1 = await montarTenant("test-mid-t1");
    const t2 = await montarTenant("test-mid-t2");
    const usuario = await montarUsuario("mid-forasteiro@test.com");
    await prismaTest.userTenant.upsert({
      where: { userId_tenantId: { userId: usuario.id, tenantId: t1.id } },
      update: {},
      create: { userId: usuario.id, tenantId: t1.id },
    });

    const req: any = { params: { tenantSlug: t2.slug }, user: usuario };
    const res = mockRes();
    let chamouNext = false;

    await exigirMembroDoTenant(req, res, () => {
      chamouNext = true;
    });

    expect(res.statusCode).toBe(403);
    expect(chamouNext).toBe(false);
    expect(req.userTenantId).toBeUndefined();
  });

  it("deixa passar um membro e preenche userTenantId e tenantId", async () => {
    const t1 = await montarTenant("test-mid-t3");
    const usuario = await montarUsuario("mid-membro@test.com");
    const vinculo = await prismaTest.userTenant.upsert({
      where: { userId_tenantId: { userId: usuario.id, tenantId: t1.id } },
      update: {},
      create: { userId: usuario.id, tenantId: t1.id },
    });

    const req: any = { params: { tenantSlug: t1.slug }, user: usuario };
    const res = mockRes();
    let chamouNext = false;

    await exigirMembroDoTenant(req, res, () => {
      chamouNext = true;
    });

    expect(chamouNext).toBe(true);
    expect(res.statusCode).toBeUndefined();
    expect(req.userTenantId).toBe(vinculo.id);
    expect(req.tenantId).toBe(t1.id);
  });

  it("devolve 401 quando verifyJWT não populou req.user", async () => {
    const t1 = await montarTenant("test-mid-t4");
    const req: any = { params: { tenantSlug: t1.slug } };
    const res = mockRes();
    let chamouNext = false;

    await exigirMembroDoTenant(req, res, () => {
      chamouNext = true;
    });

    expect(res.statusCode).toBe(401);
    expect(chamouNext).toBe(false);
  });
});
