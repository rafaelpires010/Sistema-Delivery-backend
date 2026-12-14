/**
 * O TOKEN QUE NAO TEM `id`.
 *
 * O cadastro publico da vitrine (`POST /signup`) cunhava o token com
 * `jwt.sign({ email }, DEFAULT_TOKEN)` — so o e-mail, sem o `id`. O
 * `verifyJWT` aceita esse token sem reclamar, porque ele resolve o usuario
 * pelo e-mail e nunca olha o `id` do payload.
 *
 * O estrago estava nos controllers que reparseavam o header em vez de usar o
 * `req.user` que o middleware ja tinha carregado do banco:
 *
 *   const decoded = jwt.verify(token, ...) as { id: number };
 *   where: { userId: decoded.id }
 *
 * Com esse token `decoded.id` e `undefined`, e o Prisma 5 sem
 * `strictUndefinedChecks` DESCARTA o filtro inteiro: `where: { userId:
 * undefined }` vira "sem filtro". A consulta que deveria devolver as coisas
 * de UMA pessoa passa a devolver as de TODAS.
 *
 * Os testes abaixo cunham o token do jeito que o cadastro cunhava — de
 * proposito, sem `id` — e exigem que os controllers se escopem assim mesmo.
 * Nao e so o cadastro antigo: qualquer token assinado com o DEFAULT_TOKEN e
 * sem `id` tem de ser inofensivo, porque a defesa nao pode depender do que o
 * portador do token escreveu no payload.
 *
 * O `admin.usuarios.test.ts` ja cobre o caso vizinho, mas la os dois tokens
 * saem do `gerarToken`, que inclui o `id` — aquele negativo so prova que um
 * token COM `id` de quem nao e membro e recusado. Este aqui cobre o buraco.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { prismaTest } from "../test/db";
import adminRouter from "../routes/painel-delivery/admin";
import orderRouter from "../routes/orderRouter";

// O segredo so precisa existir e ser o mesmo dos dois lados; o teste nao
// depende do valor. Em producao ele vem do .env.
process.env.DEFAULT_TOKEN = process.env.DEFAULT_TOKEN || "segredo-de-teste";

const SLUG = "test-token-sem-id";
const EMAIL_DONA = "dona@test-token-sem-id.local";
const EMAIL_CLIENTE = "cliente@test-token-sem-id.local";
/** O que o invasor tentaria criar na loja alheia. */
const EMAIL_INTRUSO = "intruso@test-token-sem-id.local";
const EMAILS = [EMAIL_DONA, EMAIL_CLIENTE, EMAIL_INTRUSO];

let servidor: Server;
let base: string;
let cenario: {
  loja: { id: number };
  dona: { id: number };
  cliente: { id: number };
  /** O pedido da dona, na loja. O cliente nao fez nenhum. */
  pedido: { id: number };
  /** `jwt.sign({ email }, DEFAULT_TOKEN)`: sem `id`, como o cadastro cunhava. */
  tokenSemId: string;
};

async function limpar() {
  const loja = await prismaTest.tenant.findUnique({ where: { slug: SLUG } });
  if (loja) {
    await prismaTest.order_Status.deleteMany({
      where: { order: { id_tenant: loja.id } },
    });
    await prismaTest.order.deleteMany({ where: { id_tenant: loja.id } });
    await prismaTest.formasPagamento.deleteMany({
      where: { tenantId: loja.id },
    });
    await prismaTest.userTenant.deleteMany({ where: { tenantId: loja.id } });
  }
  await prismaTest.userTenant.deleteMany({
    where: { user: { email: { in: EMAILS } } },
  });
  await prismaTest.user.deleteMany({ where: { email: { in: EMAILS } } });
  if (loja) await prismaTest.tenant.delete({ where: { id: loja.id } });
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/admin", adminRouter);
  app.use("/", orderRouter);
  await new Promise<void>((pronto) => {
    servidor = app.listen(0, "127.0.0.1", pronto);
  });
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

  await limpar();

  const senha = await bcrypt.hash("senha-de-teste", 10);
  const loja = await prismaTest.tenant.create({
    data: { slug: SLUG, nome: "Loja do token sem id", main_color: "#000", OnClose: false },
  });
  const dona = await prismaTest.user.create({
    data: { nome: "Dona da loja", email: EMAIL_DONA, telefone: "11999990001", senha },
  });
  /** Sem UserTenant nenhum: e o cliente que se cadastrou na vitrine. */
  const cliente = await prismaTest.user.create({
    data: { nome: "Cliente da vitrine", email: EMAIL_CLIENTE, telefone: "11999990002", senha },
  });
  await prismaTest.userTenant.create({
    data: { userId: dona.id, tenantId: loja.id, cargo: "admin" },
  });

  const forma = await prismaTest.formasPagamento.create({
    data: { tenantId: loja.id, nome: "Dinheiro", tipo: "DINHEIRO" },
  });
  const pedido = await prismaTest.order.create({
    data: {
      id_tenant: loja.id,
      id_user: dona.id,
      formaPagamentoId: forma.id,
      troco: 0,
      shippingPrice: 0,
      preco: 30,
      subtotal: 30,
      status: "pending",
      origem: "DELIVERY",
      tempo_estimado: 30,
    },
  });

  cenario = {
    loja,
    dona,
    cliente,
    pedido,
    tokenSemId: jwt.sign(
      { email: cliente.email },
      process.env.DEFAULT_TOKEN as string
    ),
  };
});

afterAll(async () => {
  await new Promise<void>((pronto) => servidor.close(() => pronto()));
  await limpar();
});

function pedir(caminho: string, token: string, corpo?: unknown) {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (corpo) headers["Content-Type"] = "application/json";
  return fetch(`${base}${caminho}`, {
    method: corpo ? "POST" : "GET",
    headers,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
}

describe("token sem `id` no payload", () => {
  /**
   * `GET /admin/all/usersTenant` -> findUsersByLoggedUserTenants.
   *
   * O "all" e literal: a tela de usuarios do painel manda esse slug porque a
   * rota se escopa pelo token, nao pela URL. Com o `id` indefinido ela
   * devolvia TODA a tabela UserTenant da plataforma, cada loja com a lista de
   * membros (id, nome, e-mail, telefone, cargo).
   */
  it("nao devolve UserTenant de loja de que o portador nao e membro", async () => {
    const r = await pedir("/admin/all/usersTenant", cenario.tokenSemId);

    expect([200, 403]).toContain(r.status);
    if (r.status === 200) {
      const corpo = (await r.json()) as any[];
      expect(corpo).toEqual([]);
    }
  });

  /**
   * `POST /admin/all/users` -> createUser.
   *
   * O `hasAccess` e um `findFirst({ where: { userId: decoded.id, tenantId }})`:
   * com `userId` descartado, basta a loja ter UM membro qualquer para o
   * `findFirst` achar alguem e a conferencia passar. Quem se cadastrou na
   * vitrine criava conta de painel em loja alheia.
   */
  it("nao deixa criar usuario de painel em loja alheia", async () => {
    const r = await pedir("/admin/all/users", cenario.tokenSemId, {
      nome: "Intruso do painel",
      email: EMAIL_INTRUSO,
      telefone: "11999990003",
      senha: "senha-de-teste",
      tenants: [{ tenantId: cenario.loja.id, cargo: "admin" }],
    });

    expect(r.status).toBe(403);
    expect(
      await prismaTest.user.count({ where: { email: EMAIL_INTRUSO } })
    ).toBe(0);
    expect(
      await prismaTest.userTenant.count({ where: { tenantId: cenario.loja.id } })
    ).toBe(1);
  });

  /**
   * `GET /:tenantSlug/user/orders` -> getAllOrdersByUserAndTenant.
   *
   * O pior dos doze porque nao precisa de ataque nenhum: o cliente que acabou
   * de se cadastrar abre "meus pedidos" e recebe os pedidos de todos os
   * outros clientes da loja, com `user` incluido na resposta.
   */
  it("nao devolve os pedidos dos outros em 'meus pedidos'", async () => {
    const r = await pedir(`/${SLUG}/user/orders`, cenario.tokenSemId);

    expect(r.status).toBe(200);
    const corpo = (await r.json()) as any[];
    expect(corpo.map((p) => p.id)).not.toContain(cenario.pedido.id);
    expect(corpo).toEqual([]);
  });
});
