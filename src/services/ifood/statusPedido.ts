/**
 * Traduz um evento de pedido do iFood para o status da nossa esteira.
 *
 * Devolve `null` quando o evento não deve mudar nada — evento repetido, evento
 * atrasado, evento sem equivalente aqui. O chamador trata `null` como
 * "reconhece o evento e não escreve no banco", nunca como erro: o polling
 * reentrega evento não confirmado, então repetição é o caso normal.
 *
 * A esteira tem DOIS ramos, discriminados por Order.is_retirada:
 *
 *   entrega   received -> preparing -> sent -> delivered
 *   retirada  received -> preparing -> ready_for_pickup -> pickup_completed
 *
 * Por isso a função recebe o pedido, não só o status: o mesmo CONCLUDED do
 * iFood termina em `delivered` num ramo e em `pickup_completed` no outro.
 */

export type StatusLocal =
  | "received"
  | "preparing"
  | "sent"
  | "ready_for_pickup"
  | "pickup_completed"
  | "delivered"
  | "cancelled";

export type PedidoLocal = {
  status: StatusLocal;
  is_retirada: boolean;
};

/**
 * Avanço da esteira. Só serve para comparar: um evento que aponta para um
 * estágio menor ou igual ao atual é atrasado ou repetido, e é descartado.
 * `delivered` e `pickup_completed` empatam porque são o mesmo degrau em
 * ramos diferentes.
 */
const AVANCO: Record<StatusLocal, number> = {
  received: 1,
  preparing: 2,
  sent: 3,
  ready_for_pickup: 3,
  delivered: 4,
  pickup_completed: 4,
  cancelled: 4,
};

function destinoDe(evento: string, pedido: PedidoLocal): StatusLocal | null {
  switch (evento) {
    case "PLACED":
      return "received";
    case "CONFIRMED":
      return "preparing";
    case "READY_TO_PICKUP":
      // No ramo de entrega isso significa "pronto para o entregador", e a
      // nossa esteira de entrega não tem esse degrau.
      return pedido.is_retirada ? "ready_for_pickup" : null;
    case "DISPATCHED":
      // "sent" e o estagio de saiu-para-entrega do ramo de entrega. Pedido de
      // retirada nao sai para lugar nenhum: o cliente busca no balcao.
      return pedido.is_retirada ? null : "sent";
    case "CONCLUDED":
      return pedido.is_retirada ? "pickup_completed" : "delivered";
    case "CANCELLED":
      return "cancelled";
    default:
      // Eventos que nao mapeamos, como DELIVERY_DROP_CODE_REQUESTED.
      return null;
  }
}

export function proximoStatus(
  pedido: PedidoLocal,
  evento: string
): StatusLocal | null {
  const destino = destinoDe(evento, pedido);
  if (!destino) return null;

  // Cancelamento não obedece à esteira: o iFood cancela pedido já concluído
  // (disputa, chargeback) e a loja precisa enxergar isso para estornar.
  if (destino === "cancelled") {
    return pedido.status === "cancelled" ? null : "cancelled";
  }

  // Depois de cancelado, nenhum evento reabre o pedido.
  if (pedido.status === "cancelled") return null;

  if (AVANCO[destino] <= AVANCO[pedido.status]) return null;
  return destino;
}
