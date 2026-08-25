import { Prisma, TipoMovimento } from "@prisma/client";
import { calcularCustoMedio } from "./custoMedio";

export type MovimentoInput = {
  insumoId: number;
  quantidade: Prisma.Decimal; // COM SINAL: negativo = saída
  tipo: TipoMovimento;
  custoUnitario?: Prisma.Decimal; // obrigatório em entradas
};

export type OrigemMovimento = {
  tenantId: number;
  orderId?: number;
  userTenantId?: number;
  motivo?: string;
};

/**
 * Grava movimentos no razão e atualiza o saldo materializado, na mesma
 * transação. Precisa receber os movimentos JÁ AGREGADOS por insumo —
 * ver explodirFicha. O re-agrupamento não é para evitar saldoApos
 * desatualizado dentro da própria transação: o SELECT ... FOR UPDATE de
 * um segundo movimento do mesmo insumo re-lê o UPDATE ainda não
 * commitado do primeiro, então saldoApos sai correto mesmo sem
 * agregação prévia (verificado empiricamente). O motivo real é a
 * constraint @@unique([orderId, insumoId, tipo]): dois movimentos do
 * mesmo insumo e mesmo tipo sob o mesmo orderId nesta lista fariam o
 * segundo INSERT do razão violar a constraint e abortar a transação
 * inteira.
 *
 * Nunca bloqueia por falta: saldo negativo é estado válido, sinalizado
 * pelo endpoint de alertas.
 *
 * Concorrência: leitura-então-escrita (findUnique + upsert) NÃO é
 * atômico sob READ COMMITTED (o isolamento padrão do Postgres). Duas
 * transações concorrentes no mesmo insumo leriam o mesmo saldo, cada
 * uma calcularia seu próprio novoSaldo, e a segunda escrita
 * sobrescreveria a primeira (lost update) — o razão continuaria
 * correto, mas o saldo materializado divergiria dele silenciosamente.
 * Por isso cada movimento é aplicado em quatro passos:
 *   1. INSERT ... ON CONFLICT DO NOTHING — garante a linha de Stock de
 *      forma atômica, sem erro de chave duplicada entre concorrentes.
 *   2. SELECT ... FOR UPDATE — trava a linha até o fim desta transação.
 *      É trava de LINHA, dura só o que resta da transação, e nunca
 *      bloqueia venda por falta de estoque (saldo negativo é permitido).
 *   3. Cálculo em TypeScript, usando calcularCustoMedio (Task 4) — a
 *      fórmula de custo médio vive só ali, testada em unidade.
 *   4. UPDATE do saldo + INSERT do movimento no razão.
 */
export async function aplicarMovimentos(
  tx: Prisma.TransactionClient,
  movimentos: MovimentoInput[],
  origem: OrigemMovimento
): Promise<void> {
  // Ordem determinística evita deadlock quando dois pedidos concorrentes
  // tocam os mesmos insumos em ordens diferentes — com a trava de linha
  // do passo 2, isso agora é genuinamente necessário, não só cosmético.
  const ordenados = [...movimentos].sort((a, b) => a.insumoId - b.insumoId);

  for (const mov of ordenados) {
    // 1. Garante a linha, sem risco de "duplicate key" entre concorrentes.
    await tx.$executeRaw`
      INSERT INTO "Stock" ("tenantId", "insumoId", quantidade, "custoMedio", updated_at)
      VALUES (${origem.tenantId}, ${mov.insumoId}, 0, 0, NOW())
      ON CONFLICT ("insumoId") DO NOTHING
    `;

    // 2. Trava a linha até o commit/rollback desta transação.
    const [linha] = await tx.$queryRaw<
      { quantidade: Prisma.Decimal; custoMedio: Prisma.Decimal }[]
    >`
      SELECT quantidade, "custoMedio" FROM "Stock"
      WHERE "insumoId" = ${mov.insumoId}
      FOR UPDATE
    `;

    // $queryRaw devolve colunas numeric já como Prisma.Decimal (verificado
    // empiricamente), mas o Decimal(...) aqui é defensivo caso o driver
    // algum dia entregue string.
    const quantidadeAnterior = new Prisma.Decimal(linha.quantidade);
    const custoMedioAnterior = new Prisma.Decimal(linha.custoMedio);

    // 3. Calcula em TypeScript.
    const novaQuantidade = quantidadeAnterior.add(mov.quantidade);

    const ehEntrada = mov.quantidade.greaterThan(0);

    // Guarda explícita: sem isso, uma ENTRADA_COMPRA sem custoUnitario no
    // primeiro movimento de um insumo cairia em custoMedioAnterior = 0,
    // calcularCustoMedio bateria na guarda de saldo <= 0 e devolveria 0 —
    // o estoque ficaria valorizado a zero para sempre, sem erro, sem
    // exceção, e sem nenhuma anomalia que a reconciliação detecte (ela só
    // confere quantidade, não custo).
    if (ehEntrada && mov.custoUnitario === undefined) {
      throw new Error(
        `Movimento de entrada (${mov.tipo}) no insumo ${mov.insumoId} exige custoUnitario.`
      );
    }

    // Fallback só se aplica a saídas: consomem ao custo médio vigente.
    const custoUnitario = mov.custoUnitario ?? custoMedioAnterior;

    const novoCustoMedio = ehEntrada
      ? calcularCustoMedio(
          quantidadeAnterior,
          custoMedioAnterior,
          mov.quantidade,
          custoUnitario
        )
      : custoMedioAnterior; // saída consome ao custo vigente, não o altera

    // 4. Escreve o saldo e o movimento.
    await tx.stock.update({
      where: { insumoId: mov.insumoId },
      data: {
        quantidade: novaQuantidade,
        custoMedio: novoCustoMedio,
      },
    });

    await tx.stockMovement.create({
      data: {
        tenantId: origem.tenantId,
        insumoId: mov.insumoId,
        tipo: mov.tipo,
        quantidade: mov.quantidade,
        custoUnitario,
        saldoApos: novaQuantidade,
        orderId: origem.orderId,
        motivo: origem.motivo,
        userTenantId: origem.userTenantId,
      },
    });
  }
}
