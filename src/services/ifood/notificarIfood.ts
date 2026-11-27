import type { PrismaClient } from "@prisma/client";
import { acaoIfoodPara } from "./acaoIfood";
import { chamarIfood, ifoodConfigurado } from "./api";
import { corpoDaAcao, type Cancelamento } from "./corpoDaAcao";
import type { StatusLocal } from "./statusPedido";

/**
 * Avisa o iFood que o pedido mudou de status no nosso painel.
 *
 * Nunca lança: uma falha aqui não pode derrubar a atualização de status que o
 * operador acabou de fazer. O pedido já mudou no nosso banco — o certo é
 * registrar a falha e seguir, não desfazer o trabalho dele.
 *
 * Pedido que não veio do iFood sai sem fazer nada, então o chamador pode
 * invocar isto para qualquer pedido sem se perguntar a origem.
 */

export type ResultadoNotificacao = {
  enviado: boolean;
  acao?: string;
  erro?: string;
};

export async function notificarIfood(
  prisma: PrismaClient,
  orderId: number,
  cancelamento?: Cancelamento
): Promise<ResultadoNotificacao> {
  if (!ifoodConfigurado()) return { enviado: false };

  const pedido = await prisma.order.findUnique({
    where: { id: orderId },
    select: { ifoodOrderId: true, status: true, is_retirada: true },
  });
  if (!pedido?.ifoodOrderId) return { enviado: false };

  const acao = acaoIfoodPara(pedido.status as StatusLocal, pedido.is_retirada);
  if (!acao) return { enviado: false };

  const montado = corpoDaAcao(acao, cancelamento);
  if (!montado.ok) {
    // O pedido ja mudou de status aqui. Registrar e seguir e o certo: o
    // operador nao pode ficar preso porque falta um dado que a tela dele
    // deveria ter pedido.
    console.log(
      `[ifood] pedido ${pedido.ifoodOrderId}: ${acao} nao enviado - ${montado.motivo}`
    );
    return { enviado: false, acao, erro: montado.motivo };
  }

  try {
    const r = await chamarIfood(
      `/order/v1.0/orders/${pedido.ifoodOrderId}/${acao}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(montado.corpo),
      }
    );

    if (!r.ok) {
      const corpo = await r.text();
      console.error(`[ifood] ${acao} falhou: HTTP ${r.status} ${corpo.slice(0, 200)}`);
      return { enviado: false, acao, erro: `HTTP ${r.status}` };
    }

    console.log(`[ifood] ${acao} enviado para ${pedido.ifoodOrderId}`);
    return { enviado: true, acao };
  } catch (e) {
    console.error(`[ifood] ${acao} falhou:`, (e as Error).message);
    return { enviado: false, acao, erro: (e as Error).message };
  }
}
