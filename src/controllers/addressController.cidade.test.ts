/**
 * O ENDERECO QUE NAO SALVAVA.
 *
 * `id_cidade` e obrigatorio na validacao (`schema/Address.ts`), e na loja ele
 * so e preenchido pela busca do CEP: `parseInt(cepInfo.ibge)`. Quando essa
 * busca nao roda, ou roda e o ViaCEP devolve `ibge` vazio (`parseInt("")` e
 * NaN, que no JSON vira `null`), o campo chega ausente e o servidor recusa
 * com 400.
 *
 * O cliente nunca via esse 400: `useApi.ts` capturava o erro e devolvia
 * `null` em vez de lancar, e a pagina mostrava "Endereco adicionado com
 * sucesso!" sem olhar a resposta. Endereco nenhum era gravado.
 *
 * `id_cidade` e ESCRITO E NUNCA LIDO — procurei nos dois repositorios. Nao
 * entra em frete, filtro, relatorio ou qualquer regra. Recusar um endereco
 * legitimo por causa de um codigo que ninguem consulta e dano puro. O proprio
 * Checkout da loja ja mandava `parseInt(address.cityCode) || 0`, ou seja, ja
 * tratava o campo como dispensavel; so a pagina de Enderecos nao tinha essa
 * rede.
 *
 * E o mesmo principio do `validarEscolhas`: um valor corrompido ou ausente
 * nao pode RECUSAR o que e legitimo. O que nao pode afrouxar e o resto —
 * por isso o teste do endereco sem rua continua exigindo 400.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import bcrypt from "bcrypt";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { prismaTest } from "../test/db";
import addressRouter from "../routes/addressRouter";
import { gerarToken } from "../middlewares/jwt";

process.env.DEFAULT_TOKEN = process.env.DEFAULT_TOKEN || "segredo-de-teste";

const SLUG = "test-endereco-sem-cidade";
const EMAIL = "cliente@test-endereco-sem-cidade.local";

let servidor: Server;
let base: string;
let token: string;
let clienteId: number;

/** Tudo o que o formulario manda, menos o `id_cidade`. */
const ENDERECO = {
  rua: "Rua das Flores",
  numero: "123",
  cep: "01001000",
  cidade: "Sao Paulo",
  bairro: "Centro",
  estado: "SP",
  complemento: "Apto 4",
};

async function limpar() {
  await prismaTest.user_Address.deleteMany({
    where: { user: { email: EMAIL } },
  });
  await prismaTest.user.deleteMany({ where: { email: EMAIL } });
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/", addressRouter);
  await new Promise<void>((pronto) => {
    servidor = app.listen(0, "127.0.0.1", pronto);
  });
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;

  await limpar();
  const cliente = await prismaTest.user.create({
    data: {
      nome: "Cliente da vitrine",
      email: EMAIL,
      telefone: "11999990003",
      senha: await bcrypt.hash("senha-de-teste", 10),
    },
  });
  clienteId = cliente.id;
  token = gerarToken(cliente.email, cliente.id);
});

afterAll(async () => {
  await new Promise<void>((pronto) => servidor.close(() => pronto()));
  await limpar();
});

function criar(corpo: unknown) {
  return fetch(`${base}/${SLUG}/newaddress`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(corpo),
  });
}

describe("endereco sem `id_cidade` nao pode ser recusado", () => {
  it("salva quando o campo vem AUSENTE (a busca do CEP nao rodou)", async () => {
    const r = await criar(ENDERECO);
    expect(r.status).toBe(201);

    const salvo = await prismaTest.user_Address.findFirst({
      where: { id_user: clienteId, rua: ENDERECO.rua },
    });
    expect(salvo).not.toBeNull();
    expect(salvo!.numero).toBe("123");
    // O dono sai do token, nunca do corpo.
    expect(salvo!.id_user).toBe(clienteId);
  });

  it("salva quando vem NULO (`parseInt('')` e NaN, e NaN no JSON vira null)", async () => {
    const r = await criar({
      ...ENDERECO,
      rua: "Rua do IBGE Vazio",
      id_cidade: null,
    });
    expect(r.status).toBe(201);

    const salvo = await prismaTest.user_Address.findFirst({
      where: { id_user: clienteId, rua: "Rua do IBGE Vazio" },
    });
    expect(salvo).not.toBeNull();
  });

  it("PRESERVA o id_cidade quando ele vem de verdade", async () => {
    const r = await criar({
      ...ENDERECO,
      rua: "Rua Com IBGE",
      id_cidade: 3550308,
    });
    expect(r.status).toBe(201);

    const salvo = await prismaTest.user_Address.findFirst({
      where: { id_user: clienteId, rua: "Rua Com IBGE" },
    });
    expect(salvo!.id_cidade).toBe(3550308);
  });

  it("EDITAR sem mandar o codigo PRESERVA o que ja estava", async () => {
    // O formulario de edicao carrega o endereco e so reenvia o que a
    // pessoa mexeu. Se a ausencia do codigo virasse 0, editar o numero da
    // casa apagaria o codigo da cidade em silencio.
    const criado = await criar({
      ...ENDERECO,
      rua: "Rua Que Sera Editada",
      id_cidade: 3304557,
    });
    expect(criado.status).toBe(201);

    const antes = await prismaTest.user_Address.findFirst({
      where: { id_user: clienteId, rua: "Rua Que Sera Editada" },
    });
    expect(antes!.id_cidade).toBe(3304557);

    const r = await fetch(`${base}/${SLUG}/address/${antes!.id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...ENDERECO,
        rua: "Rua Que Sera Editada",
        numero: "999",
      }),
    });
    expect(r.status).toBe(200);

    const depois = await prismaTest.user_Address.findUnique({
      where: { id: antes!.id },
    });
    expect(depois!.numero).toBe("999");
    expect(depois!.id_cidade).toBe(3304557);
  });

  it("CONTINUA recusando o que falta de verdade: endereco sem rua", async () => {
    const semRua = { ...ENDERECO, rua: "" };
    const r = await criar(semRua);
    expect(r.status).toBe(400);
  });

  it("CONTINUA exigindo token: sem ele e 401, nao 201", async () => {
    const r = await fetch(`${base}/${SLUG}/newaddress`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ENDERECO),
    });
    expect([401, 403]).toContain(r.status);
  });
});
