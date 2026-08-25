import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { calcularCustoMedio } from "./custoMedio";

const D = (n: string | number) => new Prisma.Decimal(n);

describe("calcularCustoMedio", () => {
  it("pondera saldo existente com a entrada nova", () => {
    // 15.000g a R$0,042 + 5.000g a R$0,050 => R$0,044
    const r = calcularCustoMedio(D(15000), D("0.042"), D(5000), D("0.050"));
    expect(r.toFixed(6)).toBe("0.044000");
  });

  it("com saldo ZERO, adota o custo da entrada", () => {
    const r = calcularCustoMedio(D(0), D("0.042"), D(1000), D("0.060"));
    expect(r.toFixed(6)).toBe("0.060000");
  });

  it("com saldo NEGATIVO, adota o custo da entrada e não pondera", () => {
    // A ponderação daria (-100*0.042 + 500*0.050)/400 = R$0,0520 — errado.
    // Saldo negativo significa que já vendemos o que não tínhamos; o
    // custo anterior não descreve nada de físico. Recomeça limpo.
    const r = calcularCustoMedio(D(-100), D("0.042"), D(500), D("0.050"));
    expect(r.toFixed(6)).toBe("0.050000");
  });

  it("saldo negativo que compensa a entrada tambem cai na guarda 1", () => {
    // Saldo -500 é <= 0, então dispara a guarda 1 antes do denominador
    // ser calculado. Este teste re-cobre a guarda 1, não a guarda 2.
    const r = calcularCustoMedio(D(-500), D("0.042"), D(500), D("0.050"));
    expect(r.toFixed(6)).toBe("0.050000");
  });

  it("guarda defensiva: denominador zero com qtdEntrada fora de dominio", () => {
    // Saldo positivo 500, entrada negativa -500 => denominador = 0.
    // Saldo > 0 contorna a guarda 1, e o denominador zero dispara a guarda 2.
    // aplicarMovimentos nunca produz qtdEntrada negativa, mas a guarda existe
    // para travar o comportamento se essa pré-condição for quebrada no futuro.
    const r = calcularCustoMedio(D(500), D("0.042"), D(-500), D("0.050"));
    expect(r.toFixed(6)).toBe("0.050000");
  });

  it("mantém precisão sem erro de ponto flutuante", () => {
    const r = calcularCustoMedio(D(1), D("0.1"), D(2), D("0.2"));
    // (1*0.1 + 2*0.2)/3 = 0.5/3
    expect(r.toFixed(6)).toBe("0.166667");
  });
});
