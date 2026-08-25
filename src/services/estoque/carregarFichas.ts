import { prisma } from "../../lib/prisma";
import type { FichaResolvida } from "./types";

/**
 * Carrega as fichas dos produtos vendidos. Chamado FORA da transação —
 * a transação do Prisma expira em 5s e não deve ficar aberta durante
 * I/O que não precisa de atomicidade.
 *
 * Isolamento por tenant: o filtro `tenantId` abaixo já garante que só
 * fichas do tenant correto são carregadas. Os insumos referenciados por
 * essas fichas (FichaTecnicaItem.insumoId) herdam esse isolamento
 * porque a criação da ficha (fora do escopo desta task) só permite
 * associar insumos do mesmo tenant — não há checagem redundante aqui
 * porque a query já garante o filtro na origem.
 */
export async function carregarFichas(
  tenantId: number,
  productIds: number[]
): Promise<Map<number, FichaResolvida>> {
  if (productIds.length === 0) return new Map();

  const fichas = await prisma.fichaTecnica.findMany({
    where: { tenantId, productId: { in: productIds } },
    include: { itens: true },
  });

  return new Map(
    fichas
      .filter((f) => f.productId !== null)
      .map((f) => [
        f.productId!,
        {
          productId: f.productId!,
          itens: f.itens.map((i) => ({
            insumoId: i.insumoId,
            quantidade: i.quantidade,
          })),
        },
      ])
  );
}
