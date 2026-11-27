import type { StatusLocal } from "./statusPedido";

/**
 * O operador pode mover este pedido para este status pelo painel?
 *
 * Só existe por uma limitação real da API do iFood: para pedido entregue pela
 * loja não há operação de conclusão — dez caminhos foram testados contra a API
 * (conclude, concluded, complete, delivered, finish, deliver, em v1 e v2, mais
 * statuses e status) e todos respondem 404. Quem conclui é o iFood, e o evento
 * CONCLUDED chega pelo polling.
 *
 * Sem esta trava, o painel marcaria o pedido como entregue enquanto o Gestor de
 * Pedidos continuaria mostrando "Em rota", e não haveria como reconciliar as
 * duas telas.
 */

export const ORIGEM_IFOOD = "IFOOD";

/** Estados finais que só o iFood pode atribuir a um pedido dele. */
const FINAIS_DO_IFOOD: StatusLocal[] = ["delivered", "pickup_completed"];

export function mudancaManualPermitida(
  origem: string,
  novoStatus: StatusLocal
): boolean {
  if (origem !== ORIGEM_IFOOD) return true;
  return !FINAIS_DO_IFOOD.includes(novoStatus);
}
