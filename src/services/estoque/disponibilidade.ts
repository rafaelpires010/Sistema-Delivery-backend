import { Prisma } from "@prisma/client";

/**
 * Um produto pode ser vendido AGORA, olhando só o estoque?
 *
 * Isto é disponibilidade, não a intenção do lojista. `Product.ativo` continua
 * sendo dele: é o que ele ligou ou desligou no painel. A disponibilidade é
 * derivada do saldo, e as duas se combinam — o produto aparece quando está
 * ativo E disponível.
 *
 * Misturar as duas coisas numa coluna só apagaria a diferença entre "o dono
 * desligou" e "acabou o queijo", e quando o queijo voltasse não haveria como
 * saber se o produto devia voltar junto.
 */

/** Quantidade de cada insumo que UMA unidade do produto consome. */
export type ConsumoUnitario = Map<number, Prisma.Decimal>;

/** Saldo atual por insumo. Insumo ausente do mapa é saldo zero. */
export type SaldoPorInsumo = Map<number, Prisma.Decimal>;

export function produtoDisponivel(
  consumo: ConsumoUnitario,
  saldo: SaldoPorInsumo
): boolean {
  // Sem ficha técnica não há o que checar. Marcar como indisponível esconderia
  // do cardápio todo produto que o lojista ainda não fichou.
  if (consumo.size === 0) return true;

  for (const [insumoId, necessario] of consumo) {
    // Insumo cadastrado que nunca recebeu movimento não tem linha em Stock.
    // Ausência é zero, não "sem restrição".
    const disponivelDoInsumo = saldo.get(insumoId) ?? new Prisma.Decimal(0);
    if (disponivelDoInsumo.lessThan(necessario)) return false;
  }

  return true;
}
