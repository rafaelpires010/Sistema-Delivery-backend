import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  ocorrenciasNoIntervalo,
  semAsMaterializadas,
  vencimentoNoMes,
  type MoldeDeDespesa,
} from "./ocorrenciasFixas";

const molde = (p: Partial<MoldeDeDespesa> = {}): MoldeDeDespesa => ({
  id: 1,
  nome: "Aluguel",
  valor: new Prisma.Decimal("2500.00"),
  diaVencimento: 5,
  inicio: "2026-01-01",
  fim: null,
  ativo: true,
  categoriaId: null,
  ...p,
});

describe("vencimentoNoMes", () => {
  it("dia normal", () => {
    expect(vencimentoNoMes("2026-03-01", 5)).toBe("2026-03-05");
  });

  /**
   * "Todo dia 31" em fevereiro não é 3 de março. Empurrar para o mês
   * seguinte faria a despesa pular fevereiro e dobrar em março.
   */
  it("dia 31 em fevereiro cai no último dia de fevereiro", () => {
    expect(vencimentoNoMes("2026-02-01", 31)).toBe("2026-02-28");
    expect(vencimentoNoMes("2028-02-01", 31)).toBe("2028-02-29");
  });

  it("dia 31 em mês de 30 dias", () => {
    expect(vencimentoNoMes("2026-04-01", 31)).toBe("2026-04-30");
  });

  it("dia 31 em mês de 31 dias fica no 31", () => {
    expect(vencimentoNoMes("2026-03-01", 31)).toBe("2026-03-31");
  });
});

describe("ocorrenciasNoIntervalo", () => {
  it("gera uma conta por mês do intervalo", () => {
    const r = ocorrenciasNoIntervalo([molde()], "2026-01-01", "2026-03-31");
    expect(r.map((o) => o.vencimento)).toEqual([
      "2026-01-05",
      "2026-02-05",
      "2026-03-05",
    ]);
    expect(r[0].competencia).toBe("2026-01-01");
    expect(r[1].competencia).toBe("2026-02-01");
  });

  /**
   * O filtro é pelo VENCIMENTO, não pelo mês: perguntar por 1 a 10 de março
   * não pode trazer o aluguel que vence dia 25.
   */
  it("não traz vencimento fora do intervalo, mesmo no mês pedido", () => {
    const r = ocorrenciasNoIntervalo(
      [molde({ diaVencimento: 25 })],
      "2026-03-01",
      "2026-03-10"
    );
    expect(r).toEqual([]);
  });

  it("traz o que vence dentro de um intervalo que atravessa meses", () => {
    const r = ocorrenciasNoIntervalo([molde()], "2026-02-20", "2026-03-10");
    expect(r.map((o) => o.vencimento)).toEqual(["2026-03-05"]);
  });

  it("não gera antes do início", () => {
    const r = ocorrenciasNoIntervalo(
      [molde({ inicio: "2026-02-01" })],
      "2026-01-01",
      "2026-03-31"
    );
    expect(r.map((o) => o.vencimento)).toEqual(["2026-02-05", "2026-03-05"]);
  });

  /** Despesa que começa dia 20 não deve uma conta que venceu dia 5. */
  it("início no meio do mês pula o vencimento já passado", () => {
    const r = ocorrenciasNoIntervalo(
      [molde({ inicio: "2026-02-20" })],
      "2026-02-01",
      "2026-03-31"
    );
    expect(r.map((o) => o.vencimento)).toEqual(["2026-03-05"]);
  });

  it("para de gerar depois do fim", () => {
    const r = ocorrenciasNoIntervalo(
      [molde({ fim: "2026-02-28" })],
      "2026-01-01",
      "2026-04-30"
    );
    expect(r.map((o) => o.vencimento)).toEqual(["2026-01-05", "2026-02-05"]);
  });

  it("fim no meio do mês corta o vencimento posterior", () => {
    const r = ocorrenciasNoIntervalo(
      [molde({ diaVencimento: 25, fim: "2026-02-10" })],
      "2026-01-01",
      "2026-03-31"
    );
    expect(r.map((o) => o.vencimento)).toEqual(["2026-01-25"]);
  });

  /** Pausado não gera nada — nem o atrasado. O rótulo da tela diz isso. */
  it("molde inativo não gera ocorrência nenhuma", () => {
    expect(
      ocorrenciasNoIntervalo([molde({ ativo: false })], "2026-01-01", "2026-12-31")
    ).toEqual([]);
  });

  it("ordena por vencimento e desempata pelo nome", () => {
    const r = ocorrenciasNoIntervalo(
      [
        molde({ id: 1, nome: "Internet", diaVencimento: 10 }),
        molde({ id: 2, nome: "Aluguel", diaVencimento: 10 }),
        molde({ id: 3, nome: "Contador", diaVencimento: 5 }),
      ],
      "2026-03-01",
      "2026-03-31"
    );
    expect(r.map((o) => o.nome)).toEqual(["Contador", "Aluguel", "Internet"]);
  });

  it("intervalo invertido é vazio", () => {
    expect(ocorrenciasNoIntervalo([molde()], "2026-03-31", "2026-03-01")).toEqual(
      []
    );
  });

  it("vários moldes convivem", () => {
    const r = ocorrenciasNoIntervalo(
      [
        molde({ id: 1, nome: "Aluguel", diaVencimento: 5 }),
        molde({ id: 2, nome: "Salarios", diaVencimento: 31, valor: new Prisma.Decimal("8000") }),
      ],
      "2026-02-01",
      "2026-02-28"
    );
    expect(r.map((o) => [o.nome, o.vencimento])).toEqual([
      ["Aluguel", "2026-02-05"],
      ["Salarios", "2026-02-28"],
    ]);
  });
});

describe("semAsMaterializadas", () => {
  const ocorrencias = ocorrenciasNoIntervalo([molde()], "2026-01-01", "2026-03-31");

  /**
   * Sem esta subtração a conta paga apareceria duas vezes — uma como
   * lançamento real e outra como ocorrência calculada — e o mês fecharia
   * com o aluguel em dobro.
   */
  it("tira o mês que já virou lançamento", () => {
    const r = semAsMaterializadas(ocorrencias, [
      { despesaFixaId: 1, competencia: "2026-02-01" },
    ]);
    expect(r.map((o) => o.competencia)).toEqual(["2026-01-01", "2026-03-01"]);
  });

  it("molde diferente no mesmo mês não é tirado", () => {
    const r = semAsMaterializadas(ocorrencias, [
      { despesaFixaId: 99, competencia: "2026-02-01" },
    ]);
    expect(r).toHaveLength(3);
  });

  it("lançamento avulso (sem molde) não tira nada", () => {
    const r = semAsMaterializadas(ocorrencias, [
      { despesaFixaId: null, competencia: null },
    ]);
    expect(r).toHaveLength(3);
  });
});
