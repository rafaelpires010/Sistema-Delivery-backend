/**
 * Quanto custa entregar a uma dada distância.
 *
 * Separado de `shippingService` porque isto é a REGRA, e lá é a busca no
 * banco. A regra precisa ser testável sem Prisma, e precisa existir num lugar
 * só: o painel mostra uma prévia desta mesma conta enquanto o lojista digita,
 * e duas versões dela divergiriam no primeiro ajuste.
 */

export type ZonaDeEntrega = {
  /** Além disto, não entrega. */
  maxDistanceKm: number;
  /** Taxa básica, cobrada em toda entrega dentro da área. */
  fixedFee: number;
  /** Quanto a taxa básica já cobre, sem adicional. */
  fixedDistanceKm: number;
  /** Preço de cada km acima de `fixedDistanceKm`. */
  additionalKmFee: number;
};

/**
 * `null` quando o endereço está fora da área — que é diferente de taxa zero.
 * Devolver 0 ali faria "não entrego" virar "entrego de graça".
 */
export function taxaDeEntrega(
  zona: ZonaDeEntrega,
  distanciaKm: number
): number | null {
  if (distanciaKm > zona.maxDistanceKm) return null;

  if (distanciaKm <= zona.fixedDistanceKm) return zona.fixedFee;

  /**
   * ARREDONDA PARA CIMA, por km começado.
   *
   * 5,1 km paga o mesmo que 6 km. É assim que a cobrança sempre funcionou e
   * é o que o lojista espera ("passou de 5, conta 6"); trocar por fração
   * mudaria silenciosamente o preço de toda entrega já cadastrada.
   */
  const kmExcedentes = Math.ceil(distanciaKm - zona.fixedDistanceKm);
  return zona.fixedFee + kmExcedentes * zona.additionalKmFee;
}
