import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  margemLiquidaDoPreco,
  montarLinhaDePreco,
  percentualDeFixos,
  precoSugerido,
  somaDosPercentuais,
  taxaMediaPonderada,
  type Percentuais,
} from "./precificacao";

const d = (v: string | number) => new Prisma.Decimal(v);

const pct = (p: Partial<Percentuais> = {}): Percentuais => ({
  fixos: d(0),
  taxas: d(0),
  impostos: d(0),
  margem: d(0),
  ...p,
});

describe("precoSugerido", () => {
  /**
   * O erro que o modulo existe para nao cometer: com 50% de percentuais, um
   * custo de R$ 10 vira R$ 20, e nao R$ 15. Multiplicar por 1,5 deixaria
   * R$ 5 para cobrir R$ 7,50.
   */
  it("divide, não multiplica", () => {
    const p = pct({ fixos: d(20), taxas: d(10), margem: d(20) });
    expect(precoSugerido(d(10), p)!.toFixed(2)).toBe("20.00");
    // E a prova de que o 1,5 estaria errado:
    expect(precoSugerido(d(10), p)!.toFixed(2)).not.toBe("15.00");
  });

  it("sem percentual nenhum, o preço é o custo", () => {
    expect(precoSugerido(d(10), pct())!.toFixed(2)).toBe("10.00");
  });

  it("só margem", () => {
    // 10 / 0,80 = 12,50 -> 20% de 12,50 e 2,50, que e o lucro.
    expect(precoSugerido(d(10), pct({ margem: d(20) }))!.toFixed(2)).toBe("12.50");
  });

  /**
   * O resultado tem de FECHAR: o preço sugerido, devolvido à conta inversa,
   * precisa devolver exatamente a margem pedida.
   */
  it("o preço sugerido devolve a margem pedida", () => {
    const p = pct({ fixos: d(25), taxas: d("12.5"), impostos: d(6), margem: d(15) });
    const preco = precoSugerido(d("8.40"), p)!;
    const margem = margemLiquidaDoPreco(preco, d("8.40"), p)!;
    expect(Number(margem.toFixed(1))).toBeCloseTo(15, 1);
  });

  /**
   * Com os percentuais somando 100% não existe preço que feche. Devolver um
   * número gigante seria responder onde a resposta honesta é "impossível".
   */
  it("percentuais somando 100% não têm preço", () => {
    expect(precoSugerido(d(10), pct({ fixos: d(50), margem: d(50) }))).toBeNull();
  });

  it("percentuais acima de 100% não têm preço", () => {
    expect(
      precoSugerido(d(10), pct({ fixos: d(60), taxas: d(30), margem: d(40) })),
    ).toBeNull();
  });

  it("custo zero dá preço zero, não erro", () => {
    expect(precoSugerido(d(0), pct({ margem: d(30) }))!.toFixed(2)).toBe("0.00");
  });

  it("arredonda para centavos", () => {
    // 7,77 / 0,67 = 11,5970...
    expect(precoSugerido(d("7.77"), pct({ margem: d(33) }))!.toFixed(2)).toBe("11.60");
  });
});

describe("somaDosPercentuais", () => {
  it("soma as quatro parcelas", () => {
    expect(
      somaDosPercentuais(pct({ fixos: d(20), taxas: d(10), impostos: d(6), margem: d(15) })).toFixed(2),
    ).toBe("51.00");
  });
});

describe("margemLiquidaDoPreco", () => {
  it("o que sobra depois de tudo", () => {
    // custo 10 em preco 20 = 50% de custo; 100 - 20 - 10 - 50 = 20%
    const m = margemLiquidaDoPreco(d(20), d(10), { fixos: d(20), taxas: d(10), impostos: d(0) });
    expect(m!.toFixed(1)).toBe("20.0");
  });

  /**
   * Preço abaixo do custo total EXISTE, e é exatamente o que a tela precisa
   * denunciar. Trocar o negativo por zero esconderia o prejuízo.
   */
  it("devolve negativo quando o preço não cobre as contas", () => {
    const m = margemLiquidaDoPreco(d(12), d(10), { fixos: d(20), taxas: d(10), impostos: d(0) });
    // 100 - 20 - 10 - 83,33 = -13,33
    expect(Number(m!.toFixed(1))).toBeCloseTo(-13.3, 1);
    expect(m!.lessThan(0)).toBe(true);
  });

  /** Item que só existe como opção dentro de outro produto. */
  it("preço zero não tem margem", () => {
    expect(margemLiquidaDoPreco(d(0), d(5), { fixos: d(0), taxas: d(0), impostos: d(0) })).toBeNull();
  });
});

describe("percentualDeFixos", () => {
  it("fatia do faturamento", () => {
    expect(percentualDeFixos(d(10000), d(50000))!.toFixed(1)).toBe("20.0");
  });

  /** Faturamento zero daria percentual infinito: nao informa, so assusta. */
  it("sem faturamento não há percentual", () => {
    expect(percentualDeFixos(d(10000), d(0))).toBeNull();
    expect(percentualDeFixos(d(10000), d(-1))).toBeNull();
  });

  it("sem custo fixo o percentual é zero", () => {
    expect(percentualDeFixos(d(0), d(50000))!.toFixed(1)).toBe("0.0");
  });
});

describe("taxaMediaPonderada", () => {
  /**
   * Ponderada pelo valor: 90% do faturamento a 27% e 10% sem taxa dá ~24%,
   * não 13,5% (que é a média simples das duas regras e não cobriria o iFood).
   */
  it("pondera pelo valor, não pela quantidade de regras", () => {
    const m = taxaMediaPonderada([
      { bruto: d(900), taxa: d(243) },
      { bruto: d(100), taxa: d(0) },
    ]);
    expect(m!.toFixed(1)).toBe("24.3");
  });

  it("sem vendas não há taxa média", () => {
    expect(taxaMediaPonderada([])).toBeNull();
    expect(taxaMediaPonderada([{ bruto: d(0), taxa: d(0) }])).toBeNull();
  });

  it("vendas sem taxa dão zero", () => {
    expect(taxaMediaPonderada([{ bruto: d(100), taxa: d(0) }])!.toFixed(1)).toBe("0.0");
  });
});

describe("montarLinhaDePreco", () => {
  const produto = (p: Partial<Parameters<typeof montarLinhaDePreco>[0]> = {}) => ({
    productId: 1,
    nome: "Clássico",
    categoria: "Artesanais",
    ativo: true,
    precoAtual: d("34.90"),
    custoVariavel: d("8.00") as Prisma.Decimal | null,
    semFicha: false,
    custoIncompleto: false,
    ...p,
  });

  it("sugere o preço e compara com o atual", () => {
    const l = montarLinhaDePreco(
      produto(),
      pct({ fixos: d(20), taxas: d(10), margem: d(20) }),
    );
    expect(l.precoSugerido).toBe("16.00");
    expect(l.diferenca).toBe("-18.90"); // ja cobra mais que o sugerido
    expect(l.prejuizo).toBe(false);
  });

  /** Sem custo não há o que precificar — e não se inventa um preço. */
  it("produto sem receita não recebe sugestão", () => {
    const l = montarLinhaDePreco(
      produto({ custoVariavel: null, semFicha: true }),
      pct({ margem: d(20) }),
    );
    expect(l.custoVariavel).toBeNull();
    expect(l.precoSugerido).toBeNull();
    expect(l.margemAtual).toBeNull();
    expect(l.diferenca).toBeNull();
  });

  it("marca prejuízo quando o preço não cobre as contas", () => {
    const l = montarLinhaDePreco(
      produto({ precoAtual: d("10.00"), custoVariavel: d("8.00") }),
      pct({ fixos: d(20), taxas: d(10), margem: d(20) }),
    );
    expect(l.prejuizo).toBe(true);
    expect(Number(l.margemAtual)).toBeLessThan(0);
  });

  it("preserva o aviso de custo incompleto", () => {
    const l = montarLinhaDePreco(
      produto({ custoIncompleto: true }),
      pct({ margem: d(20) }),
    );
    expect(l.custoIncompleto).toBe(true);
    // O preço sugerido sai mesmo assim, mas é um PISO — a tela avisa.
    expect(l.precoSugerido).toBe("10.00");
  });

  /**
   * O custo entra na conta JA arredondado para centavos: a tela mostra
   * R$ 1,97 e quem refizer a divisão à mão tem de chegar no mesmo preço.
   */
  it("o preço sugerido fecha com o custo que a tela mostra", () => {
    const l = montarLinhaDePreco(
      produto({ custoVariavel: d("1.974") }),
      pct({ fixos: d(15), impostos: d(6), margem: d(20) }),
    );
    expect(l.custoVariavel).toBe("1.97");
    // 1,97 / 0,59 = 3,3389... -> 3,34, e nao 3,35 (que viria de 1,974).
    expect(l.precoSugerido).toBe("3.34");
  });

  it("percentuais impossíveis deixam a sugestão em branco", () => {
    const l = montarLinhaDePreco(produto(), pct({ fixos: d(80), margem: d(30) }));
    expect(l.precoSugerido).toBeNull();
    expect(l.diferenca).toBeNull();
    // A margem atual continua sendo calculável: ela não depende do divisor.
    expect(l.margemAtual).not.toBeNull();
  });
});
