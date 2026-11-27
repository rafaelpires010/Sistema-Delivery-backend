import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";

/**
 * Custo medio de cada insumo, pelos lotes que ainda tem saldo.
 *
 * NAO e coluna do banco: e derivado da media ponderada dos lotes, e a regra
 * tem duas exclusoes que importam.
 *
 *   `quantidade > 0`  — lote consumido nao entra na media. Incluir lotes
 *                       zerados puxaria o custo para precos que nao existem
 *                       mais na prateleira.
 *   `semOrigem = false` — o lote virtual existe para o saldo fechar quando o
 *                       sistema consome o que nunca entrou formalmente. Ele
 *                       nao tem preco real, so uma quantidade; media com ele
 *                       seria media com um zero inventado.
 *
 * DUPLICACAO CONHECIDA: `insumoController.listarInsumos` aplica esta mesma
 * regra dentro do SQL maior dele, por performance (uma query so para a tela
 * de Insumos). As duas precisam mudar juntas. Esta versao existe porque o
 * plano de compra precisa so do custo, e nao do resto daquela consulta.
 */
export async function custoMedioPorInsumo(
  tenantId: number
): Promise<Map<number, Prisma.Decimal>> {
  const linhas = await prisma.$queryRaw<
    Array<{ insumoId: number; custoMedio: Prisma.Decimal }>
  >`
    SELECT
      l."insumoId",
      (SUM(l.quantidade * l."custoUnitario") / SUM(l.quantidade))::numeric(18,6)
        AS "custoMedio"
    FROM "StockLote" l
    JOIN "Insumo" i ON i.id = l."insumoId"
    WHERE i."tenantId" = ${tenantId}
      AND l.quantidade > 0
      AND l."semOrigem" = false
    GROUP BY l."insumoId"
    HAVING SUM(l.quantidade) > 0
  `;

  return new Map(linhas.map((l) => [l.insumoId, l.custoMedio]));
}
