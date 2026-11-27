import type { StatusLocal } from "./statusPedido";

/**
 * Qual ação avisar ao iFood quando o pedido muda de status no nosso painel.
 *
 * É o caminho de volta da integração: sem ele o operador aceita o pedido aqui
 * e o iFood continua mostrando "aguardando confirmação" — o cliente não recebe
 * aviso, e a loja leva penalidade por não responder.
 *
 * Endpoints verificados contra a API real (todos respondem 202):
 *   POST /order/v1.0/orders/{id}/confirm
 *   POST /order/v1.0/orders/{id}/dispatch
 *   POST /order/v1.0/orders/{id}/readyToPickup
 *   POST /order/v1.0/orders/{id}/requestCancellation  (exige cancellationCode)
 */

export type AcaoIfood =
  | "confirm"
  | "dispatch"
  | "readyToPickup"
  | "requestCancellation";

export function acaoIfoodPara(
  status: StatusLocal,
  is_retirada: boolean
): AcaoIfood | null {
  switch (status) {
    case "preparing":
      return "confirm";
    case "sent":
      // Só existe no ramo de entrega; pedido de balcão não é despachado.
      return is_retirada ? null : "dispatch";
    case "ready_for_pickup":
      return is_retirada ? "readyToPickup" : null;
    case "cancelled":
      return "requestCancellation";
    default:
      // received: o pedido já nasce colocado no iFood.
      // delivered / pickup_completed: quem conclui é o iFood.
      return null;
  }
}
