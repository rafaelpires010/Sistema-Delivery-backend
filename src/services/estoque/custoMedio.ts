import { Prisma } from "@prisma/client";

/**
 * Custo médio ponderado, recalculado a cada ENTRADA.
 * Saída consome ao custo vigente e não altera a média.
 *
 *   novoMedio = (saldo * medio + qtdEntrada * custoEntrada)
 *               / (saldo + qtdEntrada)
 *
 * Guarda 1 — saldo não-positivo: se o saldo é zero ou negativo, a
 * ponderação acima não tem sentido — não existe estoque físico anterior
 * cujo custo médio pese. Nesse caso o custo da entrada passa a ser a
 * média, sem ponderação.
 *
 * Guarda 2 — denominador zero: protege contra qtdEntrada fora de domínio
 * (negativa), condição que o chamador atual (aplicarMovimentos) nunca
 * produz, mas a guarda existe como defesa contra quebra futura dessa
 * pré-condição. Também retorna o custo da entrada.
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
