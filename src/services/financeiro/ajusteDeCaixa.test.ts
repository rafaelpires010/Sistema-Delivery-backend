import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  calcularAjuste,
  diaDaConferencia,
  observacaoDoAjuste,
} from "./ajusteDeCaixa";

const d = (n: string) => new Prisma.Decimal(n);

describe("o ajuste de caixa", () => {
  it("contou MENOS do que o sistema: sumiu dinheiro, lança saída", () => {
    const a = calcularAjuste(d("1240.00"), d("1180.00"));
    expect(a).toEqual({ precisa: true, tipo: "SAIDA", valor: d("60.00") });
  });

  it("contou MAIS do que o sistema: entrou dinheiro de algum lugar", () => {
    const a = calcularAjuste(d("1180.00"), d("1240.00"));
    expect(a).toEqual({ precisa: true, tipo: "ENTRADA", valor: d("60.00") });
  });

  it("bateu: NÃO cria lançamento, porque R$ 0,00 não explica nada", () => {
    expect(calcularAjuste(d("1240.00"), d("1240.00"))).toEqual({ precisa: false });
  });

  it("o valor é sempre positivo — quem carrega o sinal é o tipo", () => {
    const a = calcularAjuste(d("500.00"), d("100.00"));
    expect(a.precisa && a.valor.greaterThan(0)).toBe(true);
  });

  it("caixa negativo que piorou ainda é saída", () => {
    // Saldo pode ser negativo: a loja gastou mais do que entrou no período.
    const a = calcularAjuste(d("-100.00"), d("-180.00"));
    expect(a).toEqual({ precisa: true, tipo: "SAIDA", valor: d("80.00") });
  });

  it("do vermelho para o azul é entrada, e o valor atravessa o zero inteiro", () => {
    const a = calcularAjuste(d("-50.00"), d("30.00"));
    expect(a).toEqual({ precisa: true, tipo: "ENTRADA", valor: d("80.00") });
  });

  it("centavos não somem: a conta é decimal, não ponto flutuante", () => {
    // Em `number`, 0.1 + 0.2 - 0.3 não dá zero. Aqui tem de dar.
    const a = calcularAjuste(d("0.30"), d("0.10").add(d("0.20")));
    expect(a).toEqual({ precisa: false });

    const b = calcularAjuste(d("1000.10"), d("1000.07"));
    expect(b.precisa && b.valor.toFixed(2)).toBe("0.03");
  });

  it("a observação guarda os DOIS números, senão a linha fica inauditável", () => {
    const texto = observacaoDoAjuste(d("1240"), d("1180"));
    expect(texto).toContain("1180.00");
    expect(texto).toContain("1240.00");
  });
});

describe("o dia da conferência", () => {
  const HOJE = "2026-12-01";

  it("sem data informada, é hoje: cliente antigo não muda de comportamento", () => {
    expect(diaDaConferencia(undefined, HOJE)).toEqual({ ok: true, dia: HOJE });
    expect(diaDaConferencia(null, HOJE)).toEqual({ ok: true, dia: HOJE });
    expect(diaDaConferencia("", HOJE)).toEqual({ ok: true, dia: HOJE });
  });

  it("aceita um dia passado: fecha-se o caixa no sábado e lança-se na segunda", () => {
    expect(diaDaConferencia("2026-11-28", HOJE)).toEqual({
      ok: true,
      dia: "2026-11-28",
    });
  });

  it("hoje continua valendo", () => {
    expect(diaDaConferencia(HOJE, HOJE)).toEqual({ ok: true, dia: HOJE });
  });

  it("recusa o futuro: não existe gaveta do dia que ainda não aconteceu", () => {
    const r = diaDaConferencia("2026-12-02", HOJE);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.erro).toContain("ainda não aconteceu");
  });

  it("recusa dia que não existe no calendário", () => {
    // "2026-02-31" vira 3 de março em silêncio num `new Date`.
    expect(diaDaConferencia("2026-02-31", HOJE).ok).toBe(false);
    expect(diaDaConferencia("28/11/2026", HOJE).ok).toBe(false);
    expect(diaDaConferencia("ontem", HOJE).ok).toBe(false);
    expect(diaDaConferencia(20261128, HOJE).ok).toBe(false);
  });
});

describe("a observação diz quando foi lançada", () => {
  const HOJE = "2026-12-01";

  it("conferência do próprio dia não ganha ruído", () => {
    const texto = observacaoDoAjuste(d("1240"), d("1180"), HOJE, HOJE);
    expect(texto).not.toContain("Lançado em");
  });

  it("conferência retroativa diz que foi lançada depois", () => {
    const texto = observacaoDoAjuste(d("1240"), d("1180"), "2026-11-28", HOJE);
    // Sem isto, a linha de 28/11 e indistinguivel de uma lancada no dia.
    expect(texto).toContain("Lançado em 01/12/2026");
  });
});
