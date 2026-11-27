import { Prisma } from "@prisma/client";
import { carregarFichas } from "./carregarFichas";
import { explodirFicha } from "./explodirFicha";
import { produtoDisponivel } from "./disponibilidade";

/**
 * Recalcula Product.disponivel para os produtos afetados por um movimento.
 *
 * Só mexe em quem tem ficha técnica que usa algum dos insumos informados —
 * produto sem ficha não tem como ser avaliado e fica fora.
 *
 * Roda na MESMA transação do movimento de propósito: o saldo precisa ser lido
 * depois da baixa, e a disponibilidade precisa ser gravada junto. Recalcular
 * depois do commit abriria uma janela em que o estoque já zerou e o cardápio
 * ainda vende.
 *
 * Não escreve em `ativo`. Essa coluna é a intenção do lojista; esta é a
 * consequência do estoque. As duas se combinam na leitura.
 */
export async function recalcularDisponibilidade(
  tx: Prisma.TransactionClient,
  tenantId: number,
  insumoIds: number[]
): Promise<void> {
  if (insumoIds.length === 0) return;

  // Produtos cuja ficha usa algum dos insumos tocados. A ficha de um insumo
  // (sub-receita) também entra: explodirFicha resolve o aninhamento, mas quem
  // aponta para o produto é sempre uma ficha com productId.
  const fichas = await tx.fichaTecnica.findMany({
    where: {
      tenantId,
      productId: { not: null },
      itens: { some: { insumoId: { in: insumoIds } } },
    },
    select: { productId: true },
  });

  const produtoIds = fichas
    .map((f) => f.productId)
    .filter((id): id is number => id !== null);
  if (produtoIds.length === 0) return;

  // As fichas vêm pelo cliente do módulo, não pela transação: elas não mudam
  // durante um movimento de estoque, e carregarFichas resolve o aninhamento.
  const resolvidas = await carregarFichas(tenantId, produtoIds);

  // O saldo, esse SIM pela transação — precisa enxergar a baixa recém-aplicada.
  const saldos = await tx.stock.findMany({
    where: { tenantId },
    select: { insumoId: true, quantidade: true },
  });
  const saldoPorInsumo = new Map(saldos.map((s) => [s.insumoId, s.quantidade]));

  for (const produtoId of produtoIds) {
    const consumo = explodirFicha(
      [{ productId: produtoId, quantidade: 1 }],
      resolvidas
    );
    const disponivel = produtoDisponivel(consumo, saldoPorInsumo);

    await tx.product.update({
      where: { id: produtoId },
      data: { disponivel },
    });
  }
}
