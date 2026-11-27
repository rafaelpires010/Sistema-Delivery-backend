import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prismaTest } from "../../test/db";
import {
  MAX_TENTATIVAS,
  enfileirarNota,
  gerarTokenDoAgente,
  marcarEntregue,
  marcarFalha,
  proximasDaFila,
  situacaoDaFila,
} from "./filaDeImpressao";

/**
 * A fila que liga o servidor na VPS a impressora dentro da loja.
 *
 * Os testes aqui cobrem as tres regras que a tabela sozinha nao garante: o
 * escopo por loja, o teto de tentativas e o fato de a linha nunca sumir.
 */

const SLUG_A = "test-fila-loja-a";
const SLUG_B = "test-fila-loja-b";

async function loja(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: slug, main_color: "#000", status: true, OnClose: false },
    select: { id: true },
  });
}

const notaDeExemplo = (tenantId: number, orderId: number | null = null) => ({
  tenantId,
  orderId,
  linhas: [{ texto: "VENDA NO BALCAO", forte: true }, { texto: "1x X-Tudo" }],
  destino: { modo: "REDE" as const, host: "192.168.0.50", porta: 9100 },
  vias: 1,
  colunas: 32,
});

let lojaA = 0;
let lojaB = 0;

beforeEach(async () => {
  lojaA = (await loja(SLUG_A)).id;
  lojaB = (await loja(SLUG_B)).id;
  await prismaTest.filaDeImpressao.deleteMany({
    where: { tenantId: { in: [lojaA, lojaB] } },
  });
});

afterAll(async () => {
  await prismaTest.filaDeImpressao.deleteMany({
    where: { tenantId: { in: [lojaA, lojaB] } },
  });
  await prismaTest.tenant.deleteMany({ where: { slug: { in: [SLUG_A, SLUG_B] } } });
});

describe("a fila de impressão", () => {
  it("a nota enfileirada volta para o agente, com destino e linhas intactos", async () => {
    await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 7));

    const [nota] = await proximasDaFila(prismaTest, lojaA);
    expect(nota.orderId).toBe(7);
    expect(nota.destino).toEqual({ modo: "REDE", host: "192.168.0.50", porta: 9100 });
    expect(nota.linhas[0]).toEqual({ texto: "VENDA NO BALCAO", forte: true });
  });

  it("devolve na ordem em que entrou: a cozinha monta na ordem dos pedidos", async () => {
    await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 1));
    await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 2));
    await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 3));

    const ids = (await proximasDaFila(prismaTest, lojaA)).map((n) => n.orderId);
    expect(ids).toEqual([1, 2, 3]);
  });

  it("uma loja NUNCA enxerga a fila da outra", async () => {
    await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 1));
    await enfileirarNota(prismaTest, notaDeExemplo(lojaB, 2));

    expect((await proximasDaFila(prismaTest, lojaA)).map((n) => n.orderId)).toEqual([1]);
    expect((await proximasDaFila(prismaTest, lojaB)).map((n) => n.orderId)).toEqual([2]);
  });

  it("impressa sai da fila, mas NAO do banco: some o rastro, some a investigação", async () => {
    const { id } = await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 9));

    expect(await marcarEntregue(prismaTest, lojaA, id)).toBe(true);
    expect(await proximasDaFila(prismaTest, lojaA)).toHaveLength(0);

    const guardada = await prismaTest.filaDeImpressao.findUnique({ where: { id } });
    expect(guardada?.entregueEm).toBeInstanceOf(Date);
  });

  it("token de uma loja não confirma a nota da outra", async () => {
    const { id } = await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 5));

    // O agente da loja B tentando marcar como impressa a nota da loja A.
    expect(await marcarEntregue(prismaTest, lojaB, id)).toBe(false);
    expect(await marcarFalha(prismaTest, lojaB, id, "nao e minha")).toBe(false);

    const intacta = await prismaTest.filaDeImpressao.findUnique({ where: { id } });
    expect(intacta?.entregueEm).toBeNull();
    expect(intacta?.tentativas).toBe(0);
  });

  it("confirmar duas vezes devolve false: agente fora de sincronia precisa saber", async () => {
    const { id } = await enfileirarNota(prismaTest, notaDeExemplo(lojaA));

    expect(await marcarEntregue(prismaTest, lojaA, id)).toBe(true);
    expect(await marcarEntregue(prismaTest, lojaA, id)).toBe(false);
  });

  it("a falha conta a tentativa e guarda o motivo", async () => {
    const { id } = await enfileirarNota(prismaTest, notaDeExemplo(lojaA));

    await marcarFalha(prismaTest, lojaA, id, "A impressora recusou a conexao.");
    await marcarFalha(prismaTest, lojaA, id, "Ainda recusando.");

    const nota = await prismaTest.filaDeImpressao.findUnique({ where: { id } });
    expect(nota?.tentativas).toBe(2);
    expect(nota?.ultimoErro).toBe("Ainda recusando.");
  });

  it("erro gigante é truncado: a pilha de rede do Windows escreve parágrafos", async () => {
    const { id } = await enfileirarNota(prismaTest, notaDeExemplo(lojaA));
    await marcarFalha(prismaTest, lojaA, id, "x".repeat(5000));

    const nota = await prismaTest.filaDeImpressao.findUnique({ where: { id } });
    expect(nota?.ultimoErro).toHaveLength(300);
  });

  it("depois do teto de tentativas a nota para de ser oferecida, e não bloqueia as novas", async () => {
    const presa = await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 100));
    for (let i = 0; i < MAX_TENTATIVAS; i++) {
      await marcarFalha(prismaTest, lojaA, presa.id, "impressora desligada");
    }
    await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 101));

    // Sem o teto, a nota ruim seria reentregue para sempre e as novas
    // ficariam atrás dela na mesma página de resultados.
    const oferecidas = await proximasDaFila(prismaTest, lojaA);
    expect(oferecidas.map((n) => n.orderId)).toEqual([101]);
  });

  it("a situação separa quem espera de quem travou: são avisos diferentes na tela", async () => {
    const presa = await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 1));
    for (let i = 0; i < MAX_TENTATIVAS; i++) {
      await marcarFalha(prismaTest, lojaA, presa.id, "sem papel");
    }
    await enfileirarNota(prismaTest, notaDeExemplo(lojaA, 2));

    const s = await situacaoDaFila(prismaTest, lojaA);
    expect(s.esperando).toBe(1);
    expect(s.presas).toBe(1);
    expect(s.maisAntiga).toBeInstanceOf(Date);
  });
});

describe("o token do agente", () => {
  it("tem 64 caracteres hexadecimais: ele não expira, então o tamanho é a defesa", () => {
    expect(gerarTokenDoAgente()).toMatch(/^[0-9a-f]{64}$/);
  });

  it("nunca repete", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => gerarTokenDoAgente()));
    expect(tokens.size).toBe(200);
  });
});
