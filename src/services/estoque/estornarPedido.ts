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
 * Idempotência é garantida pelo índice único parcial
 * stock_movement_pedido_unico (orderId, insumoId, tipo, loteId — SQL cru,
 * ver migration 20260827130000_estoque_movimento_pedido_unico_null_seguro)
 * — um segundo estorno lança erro no banco em vez de duplicar o saldo.
 * Não usar check-then-write aqui: é corrida.
 *
 * Vendas pré-lote (`v.loteId` NULL) são o caso delicado: `loteId: v.loteId`
 * abaixo passa o `null` ADIANTE (não converte para `undefined`) —
 * aplicarMovimentos trata `loteId: null` como um caminho próprio
 * (aplicarReversaoSemLote), que grava a reversão TAMBÉM com loteId NULL,
 * em vez de ir ao lote virtual como um ajuste comum iria. Isso é o que
 * faz um segundo estorno da MESMA venda pré-lote — inclusive um segundo
 * estorno que colide com um estorno pré-migração já existente, gravado
 * quando lote nem existia — colidir sob NULLS NOT DISTINCT em vez de
 * passar batido e creditar o estoque duas vezes em silêncio. Ver a
 * docstring de aplicarReversaoSemLote para o raciocínio completo.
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
      // Devolve ao MESMO lote que foi consumido (número) ou, se a venda
      // é pré-lote (null), preserva o null — ver docstring acima.
      loteId: v.loteId,
    })),
    { tenantId, orderId }
  );
}
