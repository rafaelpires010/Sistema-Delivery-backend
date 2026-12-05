/**
 * O cadastro publico nao pode conceder papel.
 *
 * POST /signup e a rota de cadastro de cliente da vitrine: sem token, sem
 * middleware, aberta na internet. O schema aceitava `admin: z.boolean()` e o
 * controller, quando esse booleano vinha true, criava um UserRole com o
 * SUPER_ADMIN_ROLE — o mesmo vinculo que o signinSuperAdmin
 * (authTenant.ts:98) exige para liberar o painel da plataforma. Um campo no
 * corpo de um formulario publico valia super admin.
 *
 * Estes testes prendem os dois lados: {"admin": true} vira usuario comum e
 * nao abre o painel, e o cadastro de verdade da vitrine continua igual —
 * mesmo status, mesmo formato de resposta, token que presta.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { prismaTest } from "../test/db";
import authRouter from "../routes/auth";
import superAdminRouter from "../routes/painel-adm/superAdmin";
import { signupSchema } from "../schema/signup";

// Os dois segredos so precisam existir e serem os mesmos dos dois lados; o
// teste nao depende do valor. Em producao vem do .env, que o vitest nao
// carrega.
process.env.DEFAULT_TOKEN = process.env.DEFAULT_TOKEN || "segredo-de-teste";
process.env.SUPER_ADMIN_ROLE =
  process.env.SUPER_ADMIN_ROLE || "SUPER_ADMIN_TESTE";

const CODIGO_SUPER_ADMIN = process.env.SUPER_ADMIN_ROLE as string;

const EMAIL_ESPERTO = "esperto@test-signup.local";
const EMAIL_CLIENTE = "cliente@test-signup.local";
const EMAILS = [EMAIL_ESPERTO, EMAIL_CLIENTE];

const SENHA = "senha-de-teste";

let servidor: Server;
let base: string;

async function limpar() {
  const usuarios = await prismaTest.user.findMany({
    where: { email: { in: EMAILS } },
    select: { id: true },
  });
  const ids = usuarios.map((u) => u.id);
  if (ids.length > 0) {
    await prismaTest.userRole.deleteMany({ where: { userId: { in: ids } } });
    await prismaTest.valoresFaturamento.deleteMany({
      where: { userId: { in: ids } },
    });
    await prismaTest.userTenant.deleteMany({ where: { userId: { in: ids } } });
    await prismaTest.user.deleteMany({ where: { id: { in: ids } } });
  }
}

function cadastrar(corpo: Record<string, unknown>) {
  return fetch(`${base}/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/", authRouter);
  app.use("/super-admin", superAdminRouter);
  await new Promise<void>((pronto) => {
    servidor = app.listen(0, "127.0.0.1", pronto);
  });
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

  await limpar();

  // A role precisa EXISTIR para o teste valer alguma coisa. UserRole.codigo
  // tem FK para Roles.codigo: sem esta linha, o ramo antigo do signup
  // quebraria por chave estrangeira e o teste passaria pelo motivo errado,
  // escondendo a escalada em vez de prova-la.
  await prismaTest.roles.upsert({
    where: { codigo: CODIGO_SUPER_ADMIN },
    update: {},
    create: {
      codigo: CODIGO_SUPER_ADMIN,
      role: "Super administrador da plataforma",
    },
  });
});

afterAll(async () => {
  await limpar();
  await new Promise<void>((pronto) => servidor.close(() => pronto()));
});

describe("POST /signup nao concede papel", () => {
  it("o schema nao aceita mais o campo admin", () => {
    const analisado = signupSchema.parse({
      nome: "Pessoa Esperta",
      telefone: "11999999999",
      email: EMAIL_ESPERTO,
      senha: SENHA,
      admin: true,
    });

    // O z.object do zod descarta chave desconhecida em vez de recusar o
    // corpo: `admin` some do dado validado e nunca chega ao controller.
    expect(analisado).not.toHaveProperty("admin");
  });

  it("cria usuario comum e nenhum UserRole quando o corpo manda admin true", async () => {
    const resposta = await cadastrar({
      nome: "Pessoa Esperta",
      telefone: "11999999999",
      email: EMAIL_ESPERTO,
      senha: SENHA,
      admin: true,
    });

    // Chave desconhecida nao pode virar 400: seria mudanca de comportamento
    // para qualquer cliente antigo que ainda mande o campo.
    expect(resposta.status).toBe(201);

    const criado = await prismaTest.user.findUnique({
      where: { email: EMAIL_ESPERTO },
      select: { id: true },
    });
    expect(criado).not.toBeNull();

    const papeis = await prismaTest.userRole.findMany({
      where: { userId: criado!.id },
    });
    expect(papeis).toEqual([]);
  });

  it("nao cria o ValoresFaturamento que vinha junto da role", async () => {
    const criado = await prismaTest.user.findUnique({
      where: { email: EMAIL_ESPERTO },
      select: { id: true },
    });
    const faturamento = await prismaTest.valoresFaturamento.findUnique({
      where: { userId: criado!.id },
    });
    expect(faturamento).toBeNull();
  });

  it("o usuario cadastrado com admin true nao entra no painel da plataforma", async () => {
    const resposta = await fetch(`${base}/super-admin/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL_ESPERTO, senha: SENHA }),
    });

    expect(resposta.status).toBe(403);
  });
});

describe("o cadastro da vitrine continua funcionando", () => {
  it("devolve 201, token valido e o mesmo formato de resposta de antes", async () => {
    // Exatamente o corpo que delivery-hub-multitenant manda em
    // src/lib/useApi.ts:96 (tela de Login.tsx:88): nenhum campo `admin`.
    const resposta = await cadastrar({
      nome: "Cliente da Vitrine",
      telefone: "11988887777",
      email: EMAIL_CLIENTE,
      senha: SENHA,
    });

    expect(resposta.status).toBe(201);

    const corpo = await resposta.json();
    expect(Object.keys(corpo).sort()).toEqual(["message", "token", "user"]);
    expect(corpo.user).toEqual({
      nome: "Cliente da Vitrine",
      email: EMAIL_CLIENTE,
      telefone: "11988887777",
    });

    const conteudo = jwt.verify(
      corpo.token,
      process.env.DEFAULT_TOKEN as string
    ) as { email: string };
    expect(conteudo.email).toBe(EMAIL_CLIENTE);
  });

  it("o cliente da vitrine tambem sai sem papel nenhum", async () => {
    const criado = await prismaTest.user.findUnique({
      where: { email: EMAIL_CLIENTE },
      select: { id: true },
    });
    const papeis = await prismaTest.userRole.findMany({
      where: { userId: criado!.id },
    });
    expect(papeis).toEqual([]);
  });
});
