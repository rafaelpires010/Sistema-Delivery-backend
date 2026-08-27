import { Prisma } from "@prisma/client";
import { aplicarMovimentos } from "./aplicarMovimentos";

/**
 * Devolve ao estoque o que a venda consumiu.
 *
 * Não apaga a saída original — o razão é imutável. Grava uma linha de
 * sinal oposto, preservando o histórico de que o pedido existiu e foi
 * cancelado.
 *
 * O custo vem da linha original, não do custo médio vigente: uma compra
 * entre a venda e o cancelamento pode ter mexido na média, e estornar
 * ao valor novo inventaria lucro ou prejuízo que não aconteceu.
 *
 * Cada estorno devolve ao MESMO lote (`loteId`) de onde a venda tirou —
 * com FEFO, uma venda que atravessa vários lotes grava um SAIDA_VENDA por
 * lote, e o estorno espelha isso, uma linha por lote de origem.
 *
 * Idempotência é garantida pela constraint @@unique([orderId, insumoId,
 * tipo, loteId]) — um segundo estorno lança erro no banco em vez de
 * duplicar o saldo. Não usar check-then-write aqui: é corrida.
 */
export async function estornarPedido(
  tx: Prisma.TransactionClient,
  orderId: number,
  tenantId: number
): Promise<void> {
  const vendas = await tx.stockMovement.findMany({
    where: { orderId, tipo: "SAIDA_VENDA" },
  });

  if (vendas.length === 0) return;

  await aplicarMovimentos(
    tx,
    vendas.map((v) => ({
      insumoId: v.insumoId,
      quantidade: v.quantidade.negated(), // saída negativa vira entrada positiva
      tipo: "ESTORNO_CANCELAMENTO" as const,
      custoUnitario: v.custoUnitario,
      // Devolve ao MESMO lote que foi consumido. Sem isto, o estorno criaria
      // lote novo ou iria ao virtual, e a rastreabilidade se perderia.
      // Vendas pré-lote (loteId nulo) caem no caminho de ajuste positivo e
      // vão ao virtual - não existe lote para devolver.
      loteId: v.loteId ?? undefined,
    })),
    { tenantId, orderId }
  );
}
