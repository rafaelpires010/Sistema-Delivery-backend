import { Prisma, TipoMovimento } from "@prisma/client";
import { ordenarFefo, type LoteConsumivel } from "./ordenarFefo";

export type MovimentoInput = {
  insumoId: number;
  quantidade: Prisma.Decimal;      // COM SINAL: negativo = saída
  tipo: TipoMovimento;
  custoUnitario?: Prisma.Decimal;  // obrigatório quando cria lote
  validade?: Date | null;          // só em entrada que cria lote
  loteId?: number;                 // só em estorno: alvo explícito
};

export type OrigemMovimento = {
  tenantId: number;
  orderId?: number;
  userTenantId?: number;
  motivo?: string;
};

const ZERO = new Prisma.Decimal(0);

/** Tipos que CRIAM lote novo. Ajuste positivo NÃO está aqui: vai ao virtual. */
const CRIA_LOTE: TipoMovimento[] = ["ENTRADA_COMPRA", "PRODUCAO_ENTRADA"];

/**
 * Grava movimentos no razão e atualiza os lotes e o agregado, na mesma
 * transação.
 *
 * Quatro caminhos, decididos por tipo e sinal:
 *   1. `loteId` explícito  -> aplica naquele lote (estorno)
 *   2. tipo em CRIA_LOTE   -> cria lote novo
 *   3. positivo, outro tipo-> lote virtual (ajuste sem procedência)
 *   4. negativo            -> consome FEFO, sobra vai ao virtual
 *
 * ORDEM DE TRAVA vs ORDEM DE CONSUMO: os movimentos são processados em ordem
 * crescente de `insumoId` (evita deadlock entre insumos), e dentro de cada
 * insumo TODOS os lotes são travados em ordem de `id` antes de qualquer
 * decisão. O FEFO acontece em memória, sobre linhas já travadas. Travar na
 * ordem do FEFO permitiria duas transações se cruzarem.
 */
export async function aplicarMovimentos(
  tx: Prisma.TransactionClient,
  movimentos: MovimentoInput[],
  origem: OrigemMovimento
): Promise<void> {
  const ordenados = [...movimentos].sort((a, b) => a.insumoId - b.insumoId);

  for (const mov of ordenados) {
    if (mov.loteId !== undefined) {
      await aplicarEmLote(tx, mov, origem, mov.loteId);
    } else if (CRIA_LOTE.includes(mov.tipo)) {
      await criarLoteEMovimento(tx, mov, origem);
    } else if (mov.quantidade.greaterThan(0)) {
      const virtual = await garantirLoteVirtual(tx, mov.insumoId, origem.tenantId);
      await aplicarEmLote(tx, mov, origem, virtual);
    } else {
      await consumirFefo(tx, mov, origem);
    }
    await recalcularAgregado(tx, mov.insumoId, origem.tenantId);
  }
}

/** INSERT ... ON CONFLICT DO NOTHING sobre o índice parcial. Atômico. */
async function garantirLoteVirtual(
  tx: Prisma.TransactionClient, insumoId: number, tenantId: number
): Promise<number> {
  await tx.$executeRaw`
    INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial",
                             quantidade,"custoUnitario",validade,"semOrigem",
                             created_at, updated_at)
    VALUES (${tenantId}, ${insumoId}, 0, 0, 0, NULL, true, NOW(), NOW())
    ON CONFLICT ("insumoId") WHERE "semOrigem" = true DO NOTHING
  `;
  const [linha] = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "StockLote"
    WHERE "insumoId" = ${insumoId} AND "semOrigem" = true
    FOR UPDATE
  `;
  return linha.id;
}

async function criarLoteEMovimento(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento
): Promise<void> {
  if (mov.custoUnitario === undefined) {
    throw new Error(
      `Movimento ${mov.tipo} no insumo ${mov.insumoId} exige custoUnitario.`
    );
  }
  const lote = await tx.stockLote.create({
    data: {
      tenantId: origem.tenantId,
      insumoId: mov.insumoId,
      quantidadeInicial: ZERO,
      quantidade: mov.quantidade,
      custoUnitario: mov.custoUnitario,
      validade: mov.validade ?? null,
      semOrigem: false,
    },
  });
  await gravarMovimento(tx, mov, origem, lote.id, mov.quantidade, mov.custoUnitario);
}

/** Aplica um delta a um lote já existente, travando-o. */
async function aplicarEmLote(
  tx: Prisma.TransactionClient, mov: MovimentoInput,
  origem: OrigemMovimento, loteId: number
): Promise<void> {
  const [lote] = await tx.$queryRaw<{ quantidade: Prisma.Decimal; custoUnitario: Prisma.Decimal }[]>`
    SELECT quantidade, "custoUnitario" FROM "StockLote"
    WHERE id = ${loteId} FOR UPDATE
  `;
  if (!lote) {
    throw new Error(`Lote ${loteId} não encontrado ao aplicar movimento.`);
  }
  const custo = mov.custoUnitario ?? lote.custoUnitario;
  await tx.stockLote.update({
    where: { id: loteId },
    data: { quantidade: lote.quantidade.add(mov.quantidade) },
  });
  await gravarMovimento(tx, mov, origem, loteId, mov.quantidade, custo);
}

async function consumirFefo(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento
): Promise<void> {
  const virtualId = await garantirLoteVirtual(tx, mov.insumoId, origem.tenantId);

  // Trava TODOS os lotes deste insumo, em ordem de id. Ordem consistente
  // entre transações => sem deadlock. O virtual já está travado acima.
  const travados = await tx.$queryRaw<LoteConsumivel[]>`
    SELECT id, quantidade, "custoUnitario", validade, "semOrigem"
    FROM "StockLote"
    WHERE "insumoId" = ${mov.insumoId}
    ORDER BY id
    FOR UPDATE
  `;

  let restante = mov.quantidade.negated();   // positivo: quanto falta consumir

  for (const lote of ordenarFefo(travados)) {
    if (restante.lessThanOrEqualTo(0)) break;
    const tirar = Prisma.Decimal.min(lote.quantidade, restante);
    await tx.stockLote.update({
      where: { id: lote.id },
      data: { quantidade: lote.quantidade.sub(tirar) },
    });
    await gravarMovimento(
      tx, mov, origem, lote.id, tirar.negated(), lote.custoUnitario
    );
    restante = restante.sub(tirar);
  }

  if (restante.greaterThan(0)) {
    // Sem cobertura: o resto vai ao virtual, com custo indefinido (0).
    const [virtual] = await tx.$queryRaw<{ quantidade: Prisma.Decimal }[]>`
      SELECT quantidade FROM "StockLote" WHERE id = ${virtualId}
    `;
    await tx.stockLote.update({
      where: { id: virtualId },
      data: { quantidade: virtual.quantidade.sub(restante) },
    });
    await gravarMovimento(tx, mov, origem, virtualId, restante.negated(), ZERO);
  }
}

async function gravarMovimento(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento,
  loteId: number, quantidade: Prisma.Decimal, custoUnitario: Prisma.Decimal
): Promise<void> {
  const [{ saldo }] = await tx.$queryRaw<{ saldo: Prisma.Decimal }[]>`
    SELECT COALESCE(SUM(quantidade), 0) AS saldo
    FROM "StockLote" WHERE "insumoId" = ${mov.insumoId}
  `;
  await tx.stockMovement.create({
    data: {
      tenantId: origem.tenantId,
      insumoId: mov.insumoId,
      tipo: mov.tipo,
      quantidade,
      custoUnitario,
      saldoApos: saldo,
      loteId,
      orderId: origem.orderId,
      motivo: origem.motivo,
      userTenantId: origem.userTenantId,
    },
  });
}

/** Stock.quantidade é agregado dos lotes — leitura rápida, não fonte de verdade. */
async function recalcularAgregado(
  tx: Prisma.TransactionClient, insumoId: number, tenantId: number
): Promise<void> {
  const [{ total }] = await tx.$queryRaw<{ total: Prisma.Decimal }[]>`
    SELECT COALESCE(SUM(quantidade), 0) AS total
    FROM "StockLote" WHERE "insumoId" = ${insumoId}
  `;
  await tx.stock.upsert({
    where: { insumoId },
    create: { tenantId, insumoId, quantidade: total },
    update: { quantidade: total },
  });
}
