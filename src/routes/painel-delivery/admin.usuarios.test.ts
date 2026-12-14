/**
 * A tela de usuarios do painel, pelos dois lados.
 *
 * 1. GET /admin/user/:userId devolvia QUALQUER usuario a QUALQUER token.
 *
 *    E "qualquer token" e mais largo do que parece: o `verifyJWT` aceita
 *    todo token assinado com o DEFAULT_TOKEN, e o cadastro publico da
 *    vitrine (`POST /signup`) emite exatamente um desses contra a mesma
 *    tabela `User`. Quem se cadastrasse como cliente em qualquer loja
 *    percorria /admin/user/1..N e levava nome, e-mail, telefone e a lista de
 *    lojas de toda a plataforma.
 *
 * 2. Quatro rotas do painel tem `:tenantSlug` que NAO e uma loja: a tela
 *    manda o literal "all". Elas chegaram a receber o
 *    `exigirMembroDoTenant`, que procurou uma loja de slug "all" e devolveu
 *    403 — listar, abrir o modal e criar usuario pararam de funcionar. Estes
 *    testes prendem as duas coisas ao mesmo tempo: fechado para quem nao
 *    tem loja em comum, aberto para quem o painel de fato usa.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import bcrypt from "bcrypt";
import { prismaTest } from "../../test/db";
import adminRouter from "./admin";
import { gerarToken } from "../../middlewares/jwt";

// O segredo so precisa existir e ser o mesmo dos dois lados; o teste nao
// depende do valor. Em producao ele vem do .env.
process.env.DEFAULT_TOKEN = process.env.DEFAULT_TOKEN || "segredo-de-teste";

const SLUG_A = "test-usuarios-a";
const SLUG_B = "test-usuarios-b";
const EMAILS = [
  "dona-a@test-usuarios.local",
  "colega-ab@test-usuarios.local",
  "cliente-vitrine@test-usuarios.local",
];

let servidor: Server;
let base: string;
let cenario: {
  lojaA: { id: number };
  lojaB: { id: number };
  dona: { id: number; token: string };
  colega: { id: number };
  cliente: { id: number; token: string };
};

async function limpar() {
  await prismaTest.userTenant.deleteMany({
    where: { user: { email: { in: EMAILS } } },
  });
  await prismaTest.user.deleteMany({ where: { email: { in: EMAILS } } });
  for (const slug of [SLUG_A, SLUG_B]) {
    const loja = await prismaTest.tenant.findUnique({ where: { slug } });
    if (!loja) continue;
    await prismaTest.userTenant.deleteMany({ where: { tenantId: loja.id } });
    await prismaTest.tenant.delete({ where: { id: loja.id } });
  }
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/admin", adminRouter);
  await new Promise<void>((pronto) => {
    servidor = app.listen(0, "127.0.0.1", pronto);
  });
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/admin`;

  await limpar();

  const senha = await bcrypt.hash("senha-de-teste", 10);
  const loja = (slug: string, nome: string) =>
    prismaTest.tenant.create({
      data: { slug, nome, main_color: "#000", OnClose: false },
    });
  const pessoa = (email: string, nome: string) =>
    prismaTest.user.create({
      data: { nome, email, telefone: "11999990000", senha },
    });

  const lojaA = await loja(SLUG_A, "Loja A");
  const lojaB = await loja(SLUG_B, "Loja B");

  const dona = await pessoa(EMAILS[0], "Dona da A");
  // O colega e das DUAS lojas de proposito: e o que prova que a resposta
  // nao vem filtrada pelas lojas de quem perguntou.
  const colega = await pessoa(EMAILS[1], "Colega de A e B");
  /** Sem UserTenant nenhum: e o cliente que se cadastrou na vitrine. */
  const cliente = await pessoa(EMAILS[2], "Cliente da vitrine");

  await prismaTest.userTenant.createMany({
    data: [
      { userId: dona.id, tenantId: lojaA.id, cargo: "admin" },
      { userId: colega.id, tenantId: lojaA.id, cargo: "operador" },
      { userId: colega.id, tenantId: lojaB.id, cargo: "operador" },
    ],
  });

  cenario = {
    lojaA,
    lojaB,
    dona: { id: dona.id, token: gerarToken(dona.email, dona.id) },
    colega: { id: colega.id },
    cliente: { id: cliente.id, token: gerarToken(cliente.email, cliente.id) },
  };
});

afterAll(async () => {
  await new Promise<void>((pronto) => servidor.close(() => pronto()));
  await limpar();
});

function pedir(caminho: string, token?: string, corpo?: unknown) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (corpo) headers["Content-Type"] = "application/json";
  return fetch(`${base}${caminho}`, {
    method: corpo ? "POST" : "GET",
    headers,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
}

describe("GET /admin/user/:userId", () => {
  it("recusa o token de quem nao divide loja com o alvo", async () => {
    const r = await pedir(`/user/${cenario.dona.id}`, cenario.cliente.token);

    expect(r.status).toBe(403);
    const corpo = (await r.json()) as any;
    // Nem de raspao: nada do cadastro pode vazar junto com a recusa.
    expect(JSON.stringify(corpo)).not.toContain(EMAILS[0]);
  });

  it("recusa sem token nenhum", async () => {
    const r = await pedir(`/user/${cenario.dona.id}`);

    expect(r.status).toBe(401);
  });

  it("atende quem divide loja com o alvo", async () => {
    const r = await pedir(`/user/${cenario.colega.id}`, cenario.dona.token);

    expect(r.status).toBe(200);
    const corpo = (await r.json()) as any;
    expect(corpo.success).toBe(true);
    expect(corpo.data.id).toBe(cenario.colega.id);
    expect(corpo.data.email).toBe(EMAILS[1]);
  });

  /**
   * O formato da resposta nao muda.
   *
   * Filtrar `tenants` para so as lojas em comum pareceria mais seguro e
   * quebraria a tela: `Users.tsx:314` inicializa `editTenants` a partir
   * desse array, e salvar o modal desvincularia o colega da loja B sem
   * ninguem pedir.
   */
  it("devolve o array tenants inteiro, inclusive a loja que o chamador nao tem", async () => {
    const r = await pedir(`/user/${cenario.colega.id}`, cenario.dona.token);
    const corpo = (await r.json()) as any;

    const ids = corpo.data.tenants.map((t: any) => t.id).sort();
    expect(ids).toEqual([cenario.lojaA.id, cenario.lojaB.id].sort());
  });

  it("deixa a pessoa ler o proprio cadastro", async () => {
    const r = await pedir(`/user/${cenario.dona.id}`, cenario.dona.token);

    expect(r.status).toBe(200);
  });
});

/**
 * O slug "all" que o painel manda.
 *
 * Estes quatro testes existem por causa de uma regressao real: ao varrer as
 * rotas eu pus `exigirMembroDoTenant` nas quatro, e como nao existe loja
 * chamada "all" o middleware devolveu 403 em todas. A tela de usuarios
 * parou inteira e nenhum teste acusou, porque todos os que eu tinha escrito
 * perguntavam "a loja A alcanca a loja B?" — nunca "a loja A ainda consegue
 * trabalhar?".
 */
describe("as rotas que o painel chama com o slug 'all'", () => {
  it("lista os usuarios das lojas do token", async () => {
    const r = await pedir(`/all/usersTenant`, cenario.dona.token);

    expect(r.status).toBe(200);
    const corpo = (await r.json()) as any[];
    expect(corpo.map((t) => t.id)).toContain(cenario.lojaA.id);
    // E so as lojas do token: a loja B nao e da dona da A.
    expect(corpo.map((t) => t.id)).not.toContain(cenario.lojaB.id);
  });

  it("devolve o catalogo de roles", async () => {
    const r = await pedir(`/all/roles`, cenario.dona.token);

    expect(r.status).toBe(200);
  });

  it("devolve o catalogo de claims", async () => {
    const r = await pedir(`/all/claims`, cenario.dona.token);

    expect(r.status).toBe(200);
  });

  it("cria usuario na loja que o chamador tem", async () => {
    const email = "novo@test-usuarios.local";
    await prismaTest.userTenant.deleteMany({ where: { user: { email } } });
    await prismaTest.user.deleteMany({ where: { email } });

    const r = await pedir(`/all/users`, cenario.dona.token, {
      nome: "Pessoa Nova",
      email,
      telefone: "11988887777",
      senha: "senha-de-teste",
      tenants: [{ tenantId: cenario.lojaA.id, cargo: "operador" }],
    });

    expect(r.status).toBe(201);

    await prismaTest.userTenant.deleteMany({ where: { user: { email } } });
    await prismaTest.user.deleteMany({ where: { email } });
  });

  /**
   * E o "all" nao virou uma porta: criar na loja B, que a dona da A nao
   * tem, continua sendo 403 — quem barra e o proprio controller, que confere
   * o vinculo com cada tenantId do CORPO.
   */
  it("nao deixa criar usuario numa loja que o chamador nao tem", async () => {
    const email = "intruso@test-usuarios.local";

    const r = await pedir(`/all/users`, cenario.dona.token, {
      nome: "Pessoa Intrusa",
      email,
      telefone: "11988887777",
      senha: "senha-de-teste",
      tenants: [{ tenantId: cenario.lojaB.id, cargo: "operador" }],
    });

    expect(r.status).toBe(403);
    expect(await prismaTest.user.findUnique({ where: { email } })).toBeNull();
  });
});
