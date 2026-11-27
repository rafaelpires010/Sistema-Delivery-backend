import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { custoMedioPorInsumo } from "./custoMedio";

/**
 * De onde saiu o preco que esta sendo usado. A distincao nao e decorativa:
 * um numero vindo de compra e FATO, um informado a mao e ESTIMATIVA, e a
 * tela que mostra "o hamburguer custa R$ 4,20" precisa dizer qual dos dois
 * sustenta o numero.
 */
export type OrigemDoPreco = "COMPRA" | "INFORMADO";

export type PrecoDeReferencia = {
  valor: Prisma.Decimal;
  origem: OrigemDoPreco;
};

/**
 * O preco de cada insumo, com a origem.
 *
 * A REGRA: o derivado vence o informado.
 *
 * Custo medio sai da media ponderada dos lotes com saldo — e o que a loja
 * realmente pagou pelo que esta na prateleira. O custo informado e um palpite
 * do lojista. Havendo os dois, o fato ganha da estimativa, sempre, sem opcao
 * de inverter: deixar escolher criaria uma tela em que o custo "certo"
 * depende de uma preferencia, e ninguem lembraria de voltar nela depois da
 * primeira compra.
 *
 * O informado existe para a LACUNA. Loja que ainda nao registrou compra
 * nenhuma tem custo medio zero em tudo, e sem isto a Lista de Compras e os
 * Planos de Producao nao conseguem custear nada — a tela inteira responde
 * "nao sei" para todos os itens.
 *
 * AUSENTE CONTINUA AUSENTE. Insumo sem lote e sem custo informado fica FORA
 * do mapa, nao entra com zero. Quem consome precisa continuar distinguindo
 * "custo desconhecido" de "custo zero", que e a regra central de todo o
 * calculo de custo deste sistema.
 */
export async function precoPorInsumo(
  tenantId: number
): Promise<Map<number, PrecoDeReferencia>> {
  const [derivado, informados] = await Promise.all([
    custoMedioPorInsumo(tenantId),
    prisma.insumo.findMany({
      where: { tenantId, custoInformado: { not: null } },
      select: { id: true, custoInformado: true },
    }),
  ]);

  const mapa = new Map<number, PrecoDeReferencia>();

  // O informado entra primeiro e o derivado sobrescreve: a ordem É a regra.
  for (const i of informados) {
    if (i.custoInformado === null) continue;
    mapa.set(i.id, { valor: i.custoInformado, origem: "INFORMADO" });
  }
  for (const [insumoId, valor] of derivado) {
    // Lote com custo zero nao e preco: e um lote sem nota, e sobrescrever o
    // informado com ele trocaria um palpite util por um zero inutil.
    if (valor.lessThanOrEqualTo(0)) continue;
    mapa.set(insumoId, { valor, origem: "COMPRA" });
  }

  return mapa;
}

/** Só os valores, para quem não precisa da origem. */
export function somenteValores(
  mapa: Map<number, PrecoDeReferencia>
): Map<number, Prisma.Decimal> {
  return new Map([...mapa].map(([id, p]) => [id, p.valor]));
}
