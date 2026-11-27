import type { AcaoIfood } from "./acaoIfood";

/**
 * Monta o corpo da chamada que avisa o iFood da mudanca de status.
 *
 * Confirmar, despachar e avisar pronto nao levam dados. Cancelar leva, e a API
 * recusa sem `cancellationCode` — verificado:
 *   "Invalid cancellation request: Field 'cancellationCode' is required"
 *
 * Nao existe codigo padrao seguro. Cancelar com o motivo errado gera penalidade
 * para a loja no iFood, entao a ausencia da escolha do operador e uma recusa
 * explicita, nao um valor inventado.
 */

export type Cancelamento = {
  codigo: string;
  /** Texto que o operador viu ao escolher. Opcional para a API. */
  descricao?: string;
};

export type CorpoMontado =
  | { ok: true; corpo: Record<string, unknown> }
  | { ok: false; motivo: string };

export function corpoDaAcao(
  acao: AcaoIfood,
  cancelamento?: Cancelamento
): CorpoMontado {
  if (acao !== "requestCancellation") {
    return { ok: true, corpo: {} };
  }

  // Um select nao preenchido manda string vazia; tratar como ausente evita
  // uma recusa da API com mensagem menos clara que esta.
  const codigo = cancelamento?.codigo?.trim();
  if (!codigo) {
    return {
      ok: false,
      motivo:
        "cancellationCode nao informado. O iFood exige o motivo do " +
        "cancelamento, e o motivo errado gera penalidade para a loja.",
    };
  }

  return {
    ok: true,
    corpo: {
      cancellationCode: codigo,
      ...(cancelamento?.descricao ? { reason: cancelamento.descricao } : {}),
    },
  };
}
