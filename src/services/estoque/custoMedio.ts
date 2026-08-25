import { Prisma } from "@prisma/client";

/**
 * Custo médio ponderado, recalculado a cada ENTRADA.
 * Saída consome ao custo vigente e não altera a média.
 *
 *   novoMedio = (saldo * medio + qtdEntrada * custoEntrada)
 *               / (saldo + qtdEntrada)
 *
 * Guarda de saldo não-positivo: se o saldo é zero ou negativo, a
 * ponderação acima não tem sentido — não existe estoque físico anterior
 * cujo custo médio pese. Pior, com saldo negativo o denominador pode
 * encolher ou zerar e produzir um custo absurdo que envenena o CMV de
 * todos os relatórios seguintes. Nesse caso o custo da entrada passa a
 * ser a média, sem ponderação.
 */
export function calcularCustoMedio(
  saldoAtual: Prisma.Decimal,
  custoMedioAtual: Prisma.Decimal,
  qtdEntrada: Prisma.Decimal,
  custoEntrada: Prisma.Decimal
): Prisma.Decimal {
  if (saldoAtual.lessThanOrEqualTo(0)) {
    return custoEntrada;
  }

  const denominador = saldoAtual.add(qtdEntrada);
  if (denominador.isZero()) {
    return custoEntrada;
  }

  return saldoAtual
    .mul(custoMedioAtual)
    .add(qtdEntrada.mul(custoEntrada))
    .div(denominador);
}
