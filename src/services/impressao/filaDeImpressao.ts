import crypto from "crypto";
import type { PrismaClient } from "@prisma/client";
import type { LinhaDaNota } from "./notaDoPedido";
import type { DestinoDeImpressao } from "./enviarParaImpressora";

/**
 * A fila de notas esperando o agente da loja.
 *
 * O servidor vive numa VPS; a impressora vive na rede da loja. Os dois nunca
 * se alcancam — `192.168.x.x` nao existe visto da internet. Entao o servidor
 * ESCREVE aqui, e um agente rodando no computador da loja le, imprime e
 * confirma.
 *
 * TRES REGRAS QUE A TABELA SOZINHA NAO GARANTE:
 *
 *   A linha nunca e apagada. Impressa, ganha `entregueEm`. Fila vazia e fila
 *   onde tudo deu certo seriam indistinguiveis se a gente apagasse, e a
 *   primeira pergunta de quem investiga e "a nota chegou a existir?".
 *
 *   Tudo e escopado por tenant, inclusive confirmar e falhar. O agente se
 *   identifica por um token de loja; sem o escopo, um token vazado marcaria
 *   como impressa a nota da loja vizinha.
 *
 *   Tentativa tem teto. Impressora desligada devolve erro a cada 3 segundos
 *   para sempre; sem teto, a fila vira um laco que esconde as notas novas
 *   atras de uma velha que nunca vai sair.
 */

/** Depois disto a nota para de ser oferecida e espera decisao de gente. */
export const MAX_TENTATIVAS = 5;

/** Quantas notas o agente leva por vez. Mais que isso e papel desperdicado
 *  se o destino estiver errado — o erro aparece antes de gastar a bobina. */
export const LIMITE_DA_BUSCA = 10;

/**
 * O segredo com que o agente se identifica.
 *
 * 32 bytes, nao 16: o token viaja em texto num cabecalho e fica salvo num
 * arquivo no balcao. Ele nao expira sozinho, entao o tamanho e a unica
 * defesa contra tentativa cega.
 */
export function gerarTokenDoAgente(): string {
  return crypto.randomBytes(32).toString("hex");
}

export type NotaParaFila = {
  tenantId: number;
  orderId: number | null;
  linhas: LinhaDaNota[];
  destino: DestinoDeImpressao;
  vias: number;
  colunas: number;
};

export type NotaDaFila = {
  id: number;
  orderId: number | null;
  linhas: LinhaDaNota[];
  destino: DestinoDeImpressao;
  vias: number;
  colunas: number;
  tentativas: number;
  criadoEm: Date;
};

export async function enfileirarNota(
  prisma: PrismaClient,
  nota: NotaParaFila
): Promise<{ id: number }> {
  const criada = await prisma.filaDeImpressao.create({
    data: {
      tenantId: nota.tenantId,
      orderId: nota.orderId,
      // `as unknown` porque o Prisma tipa Json como InputJsonValue; o formato
      // de verdade esta garantido pelos tipos de NotaParaFila.
      linhas: nota.linhas as unknown as object,
      destino: nota.destino as unknown as object,
      vias: nota.vias,
      colunas: nota.colunas,
    },
    select: { id: true },
  });
  return criada;
}

/** O que falta imprimir nesta loja, na ordem em que entrou. */
export async function proximasDaFila(
  prisma: PrismaClient,
  tenantId: number
): Promise<NotaDaFila[]> {
  const linhas = await prisma.filaDeImpressao.findMany({
    where: {
      tenantId,
      entregueEm: null,
      tentativas: { lt: MAX_TENTATIVAS },
    },
    orderBy: { id: "asc" },
    take: LIMITE_DA_BUSCA,
  });

  return linhas.map((l) => ({
    id: l.id,
    orderId: l.orderId,
    linhas: l.linhas as unknown as LinhaDaNota[],
    destino: l.destino as unknown as DestinoDeImpressao,
    vias: l.vias,
    colunas: l.colunas,
    tentativas: l.tentativas,
    criadoEm: l.criadoEm,
  }));
}

/**
 * Saiu no papel.
 *
 * `updateMany` com tenantId no filtro, e nao `update` por id: assim um id de
 * outra loja simplesmente nao casa, em vez de alterar a linha dela. Devolve
 * se alguma coisa foi afetada, para o chamador poder responder 404 em vez de
 * fingir sucesso.
 */
export async function marcarEntregue(
  prisma: PrismaClient,
  tenantId: number,
  id: number
): Promise<boolean> {
  const r = await prisma.filaDeImpressao.updateMany({
    where: { id, tenantId, entregueEm: null },
    data: { entregueEm: new Date() },
  });
  return r.count > 0;
}

/**
 * Nao saiu. Conta a tentativa e guarda o motivo.
 *
 * A mensagem fica TRUNCADA: ela vem do agente, que vem da pilha de rede do
 * Windows, e ja apareceu erro de trezentos caracteres. Guardar inteiro so
 * engorda a tabela com texto que ninguem le depois do primeiro paragrafo.
 */
export async function marcarFalha(
  prisma: PrismaClient,
  tenantId: number,
  id: number,
  erro: string
): Promise<boolean> {
  const r = await prisma.filaDeImpressao.updateMany({
    where: { id, tenantId, entregueEm: null },
    data: {
      tentativas: { increment: 1 },
      ultimoErro: erro.slice(0, 300),
    },
  });
  return r.count > 0;
}

/** Quantas notas esperam, e ha quanto tempo a mais antiga espera. */
export async function situacaoDaFila(
  prisma: PrismaClient,
  tenantId: number
): Promise<{ esperando: number; presas: number; maisAntiga: Date | null }> {
  const [esperando, presas, antiga] = await Promise.all([
    prisma.filaDeImpressao.count({
      where: { tenantId, entregueEm: null, tentativas: { lt: MAX_TENTATIVAS } },
    }),
    // Presa = estourou as tentativas. Nao e "esperando": ninguem mais vai
    // busca-la, e a tela precisa dizer isso com outras palavras.
    prisma.filaDeImpressao.count({
      where: { tenantId, entregueEm: null, tentativas: { gte: MAX_TENTATIVAS } },
    }),
    prisma.filaDeImpressao.findFirst({
      where: { tenantId, entregueEm: null },
      orderBy: { id: "asc" },
      select: { criadoEm: true },
    }),
  ]);
  return { esperando, presas, maisAntiga: antiga?.criadoEm ?? null };
}
