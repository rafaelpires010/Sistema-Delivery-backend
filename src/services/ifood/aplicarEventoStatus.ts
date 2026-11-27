import type { PrismaClient } from "@prisma/client";
import { proximoStatus, type StatusLocal } from "./statusPedido";
import { estornarPedido } from "../estoque/estornarPedido";

/**
 * Aplica um evento de status do iFood ao pedido já ingerido.
 *
 * Devolve `aplicado: false` — e não erro — nos dois casos normais: pedido que
 * nunca ingerimos (evento de outra loja, ou anterior à integração) e evento que
 * não avança a esteira (reentrega do polling, evento atrasado). O chamador
 * confirma o evento nos dois casos: insistir em reentregar algo que nunca vai
 * mudar nada só faria a fila crescer para sempre.
 */

export type EntradaEvento = {
  ifoodOrderId: string;
  evento: string;
};

export type ResultadoEvento = {
  aplicado: boolean;
  orderId?: number;
  status?: StatusLocal;
};

export async function aplicarEventoStatus(
  prisma: PrismaClient,
  entrada: EntradaEvento
): Promise<ResultadoEvento> {
  const pedido = await prisma.order.findUnique({
    where: { ifoodOrderId: entrada.ifoodOrderId },
    select: { id: true, status: true, is_retirada: true, id_tenant: true },
  });
  if (!pedido) return { aplicado: false };

  const destino = proximoStatus(
    { status: pedido.status as StatusLocal, is_retirada: pedido.is_retirada },
    entrada.evento
  );
  if (!destino) return { aplicado: false, orderId: pedido.id };

  // Status, histórico e estorno na mesma transação: o painel lê o
  // Order.status, os relatórios leem o histórico, e o estoque precisa voltar
  // junto. Gravar um sem o outro deixaria os três contando histórias
  // diferentes sobre o mesmo pedido.
  await prisma.$transaction(
    async (tx) => {
      await tx.order.update({ where: { id: pedido.id }, data: { status: destino } });
      await tx.order_Status.create({
        data: { id_order: pedido.id, status: destino, created_at: new Date() },
      });

      // A ingestão baixa estoque do pedido do iFood; cancelar tem que devolver.
      // Sem isto, cada cancelamento vira um vazamento silencioso — o insumo sai
      // da contagem e nunca volta. estornarPedido é idempotente por constraint
      // (stock_movement_pedido_unico), então uma reentrega do evento não
      // credita duas vezes.
      if (destino === "cancelled") {
        await estornarPedido(tx, pedido.id, pedido.id_tenant);
      }
    },
    { timeout: 15000 }
  );

  return { aplicado: true, orderId: pedido.id, status: destino };
}
