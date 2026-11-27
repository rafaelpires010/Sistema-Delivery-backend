import { describe, expect, it } from "vitest";
import {
  lerPrecoNoGrupo,
  precoDaOpcao,
  somaDasOpcoes,
  temPrecoProprio,
} from "./precoDaOpcao";

const opcao = (precoNoGrupo: number | null, preco = 8) => ({
  precoNoGrupo,
  product: { preco },
});

describe("precoDaOpcao", () => {
  it("sem preço próprio, herda o do produto", () => {
    expect(precoDaOpcao(opcao(null, 8))).toBe(8);
  });

  /**
   * O caso que motivou a coluna: a mesma lata dentro do combo já está paga
   * no preço do combo e não pode somar de novo.
   */
  it("zero no grupo é zero, e não o preço do produto", () => {
    expect(precoDaOpcao(opcao(0, 8))).toBe(0);
  });

  /**
   * O bug mais caro possível aqui, e silencioso: com `||` em vez de `??`, o
   * zero DELIBERADO cairia para o preço do produto e a opção gratuita
   * voltaria a ser cobrada na primeira venda.
   */
  it("zero não é tratado como ausente", () => {
    const r = precoDaOpcao(opcao(0, 99));
    expect(r).toBe(0);
    expect(r).not.toBe(99);
  });

  it("um preço diferente também vale", () => {
    expect(precoDaOpcao(opcao(2.5, 8))).toBe(2.5);
  });

  it("produto de graça com preço próprio cobra o próprio", () => {
    expect(precoDaOpcao(opcao(3, 0))).toBe(3);
  });

  it("produto de graça sem preço próprio continua de graça", () => {
    expect(precoDaOpcao(opcao(null, 0))).toBe(0);
  });
});

describe("somaDasOpcoes", () => {
  it("soma o que cada opção de fato custa", () => {
    expect(
      somaDasOpcoes([opcao(null, 8), opcao(0, 8), opcao(2.5, 8)]),
    ).toBe(10.5);
  });

  it("combo com tudo zerado soma zero", () => {
    expect(somaDasOpcoes([opcao(0, 8), opcao(0, 14)])).toBe(0);
  });

  it("nenhuma opção soma zero", () => {
    expect(somaDasOpcoes([])).toBe(0);
  });
});

describe("temPrecoProprio", () => {
  /** Sem este teste, "herda R$ 8,00" e "R$ 8,00 aqui" ficariam iguais. */
  it("distingue herdado de definido, mesmo com o mesmo valor", () => {
    expect(temPrecoProprio({ precoNoGrupo: null })).toBe(false);
    expect(temPrecoProprio({ precoNoGrupo: 8 })).toBe(true);
    expect(temPrecoProprio({ precoNoGrupo: 0 })).toBe(true);
  });
});

describe("lerPrecoNoGrupo", () => {
  it("lê um valor", () => {
    expect(lerPrecoNoGrupo("12.50")).toEqual({ ok: true, valor: 12.5 });
    expect(lerPrecoNoGrupo(0)).toEqual({ ok: true, valor: 0 });
  });

  /** Em português se digita vírgula. */
  it("aceita vírgula", () => {
    expect(lerPrecoNoGrupo("12,50")).toEqual({ ok: true, valor: 12.5 });
  });

  /** Campo apagado significa "voltar a herdar", não "de graça". */
  it("vazio e nulo limpam o preço próprio", () => {
    expect(lerPrecoNoGrupo("")).toEqual({ ok: true, valor: null });
    expect(lerPrecoNoGrupo(null)).toEqual({ ok: true, valor: null });
    expect(lerPrecoNoGrupo(undefined)).toEqual({ ok: true, valor: null });
  });

  it("zero NÃO limpa: é um preço", () => {
    expect(lerPrecoNoGrupo("0")).toEqual({ ok: true, valor: 0 });
    expect(lerPrecoNoGrupo("0,00")).toEqual({ ok: true, valor: 0 });
  });

  it("recusa o que não é preço", () => {
    for (const v of ["-1", "abc", "1.234", "10.555", "R$ 8"]) {
      expect(lerPrecoNoGrupo(v), `valor ${v}`).toEqual({ ok: false });
    }
  });
});
