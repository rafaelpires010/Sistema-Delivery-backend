import { chamarIfood } from "./api";

/**
 * Motivos de cancelamento validos para UM pedido especifico.
 *
 * A lista nao e fixa: varia com o estado e o tipo do pedido. Por isso e
 * buscada ao vivo em vez de ficar codificada aqui — uma lista chumbada ficaria
 * desatualizada em silencio e ofereceria ao operador um motivo que a API
 * recusaria na hora do envio.
 *
 * 204 significa "nenhum motivo aplicavel agora" (pedido ja concluido, por
 * exemplo), e nao erro.
 *
 * Fronteira de IO: sem teste unitario. A regra que decide o que fazer com a
 * escolha esta em corpoDaAcao, que tem teste.
 */

export type MotivoDeCancelamento = {
  cancelCodeId: string;
  description: string;
};

export async function motivosDeCancelamento(
  ifoodOrderId: string
): Promise<MotivoDeCancelamento[]> {
  const r = await chamarIfood(
    `/order/v1.0/orders/${ifoodOrderId}/cancellationReasons`
  );

  if (r.status === 204) return [];

  if (!r.ok) {
    const corpo = await r.text();
    throw new Error(
      `motivos de cancelamento: HTTP ${r.status} ${corpo.slice(0, 200)}`
    );
  }

  return r.json();
}
