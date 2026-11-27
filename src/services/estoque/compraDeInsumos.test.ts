import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  custoAprendidoPorInsumo,
  custoUnitarioDaLinha,
  diferencaDoTotal,
  lerCompra,
  lerDecimal,
  MAX_ITENS,
  quantidadeEmUnidadeBase,
  totalDaCompra,
} from "./compraDeInsumos";

const D = (n: string | number) => new Prisma.Decimal(n);
const AGORA = new Date("2026-11-18T15:00:00.000Z");

function corpo(sobre: any = {}) {
  return {
    data: "2026-11-16",
    itens: [{ insumoId: 1, quantidade: "3", fatorConversao: "4200", custoTotal: "60" }],
    ...sobre,
  };
}

function lido(sobre: any = {}) {
  const r = lerCompra(corpo(sobre), AGORA);
  if (!r.ok) throw new Error(`esperava sucesso, veio: ${r.erro}`);
  return r.compra;
}

function erro(sobre: any = {}) {
  const r = lerCompra(corpo(sobre), AGORA);
  if (r.ok) throw new Error("esperava recusa");
  return r.erro;
}

describe("lerDecimal", () => {
  it("aceita número e string", () => {
    expect(lerDecimal(12.5)?.toString()).toBe("12.5");
    expect(lerDecimal("12.5")?.toString()).toBe("12.5");
    expect(lerDecimal(" 7 ")?.toString()).toBe("7");
  });

  it("recusa o que não é número sem explodir", () => {
    for (const bruto of ["", "   ", "abc", "1.2.3", "12px", "1,5", {}, [], true, NaN, Infinity]) {
      expect(lerDecimal(bruto as unknown)).toBeNull();
    }
  });

  it("ausente é null, não zero", () => {
    expect(lerDecimal(null)).toBeNull();
    expect(lerDecimal(undefined)).toBeNull();
    // A distinção que importa: zero digitado é um valor.
    expect(lerDecimal("0")?.toString()).toBe("0");
  });
});

describe("contas da linha", () => {
  const linha = { quantidade: D(3), fatorConversao: D(4200), custoTotal: D(60) };

  it("a embalagem vira unidade base", () => {
    expect(quantidadeEmUnidadeBase(linha).toString()).toBe("12600");
  });

  it("o custo por unidade sai do total pago, nunca o contrário", () => {
    expect(custoUnitarioDaLinha(linha).toString()).toBe("0.004762");
  });

  it("compra na unidade base (fator 1) não muda nada", () => {
    expect(
      custoUnitarioDaLinha({ quantidade: D(1000), fatorConversao: D(1), custoTotal: D(50) }).toString(),
    ).toBe("0.05");
  });

  it("brinde: pagou zero, custo zero — e isso é um fato, não ausência", () => {
    expect(
      custoUnitarioDaLinha({ quantidade: D(10), fatorConversao: D(1), custoTotal: D(0) }).toString(),
    ).toBe("0");
  });

  it("divisão sem fim é cortada na escala da coluna", () => {
    // 10 / 3 = 3,33333... — seis casas é a escala de numeric(18,6).
    expect(
      custoUnitarioDaLinha({ quantidade: D(3), fatorConversao: D(1), custoTotal: D(10) }).toString(),
    ).toBe("3.333333");
  });
});

describe("total da compra", () => {
  it("soma as linhas", () => {
    expect(
      totalDaCompra([{ custoTotal: D("60.00") }, { custoTotal: D("12.90") }]).toString(),
    ).toBe("72.9");
  });

  it("lista vazia soma zero", () => {
    expect(totalDaCompra([]).toString()).toBe("0");
  });

  it("sem conferência a diferença é null, NÃO zero", () => {
    // Zero afirmaria que bateu; null diz que ninguém conferiu.
    expect(diferencaDoTotal(null, [{ custoTotal: D(60) }])).toBeNull();
  });

  it("conferiu e bateu: diferença zero", () => {
    expect(diferencaDoTotal(D("72.90"), [
      { custoTotal: D("60.00") }, { custoTotal: D("12.90") },
    ])!.toString()).toBe("0");
  });

  it("a nota cobra mais do que as linhas somam", () => {
    expect(diferencaDoTotal(D("80.00"), [{ custoTotal: D("72.90") }])!.toString()).toBe("7.1");
  });

  it("a nota cobra menos: diferença negativa", () => {
    expect(diferencaDoTotal(D("70.00"), [{ custoTotal: D("72.90") }])!.toString()).toBe("-2.9");
  });
});

describe("custo que o cadastro aprende", () => {
  const linha = (sobre: any = {}) => ({
    insumoId: 1, quantidade: D(1), fatorConversao: D(1000),
    custoTotal: D(50), validade: null, ...sobre,
  });

  it("custo por unidade base da linha", () => {
    const custos = custoAprendidoPorInsumo([linha()]);
    expect(custos.get(1)!.toString()).toBe("0.05");
  });

  it("DUAS LINHAS DO MESMO INSUMO viram a media ponderada", () => {
    // 1.000 g a R$ 40 e 3.000 g a R$ 150 = 4.000 g por R$ 190.
    const custos = custoAprendidoPorInsumo([
      linha({ custoTotal: D(40) }),
      linha({ quantidade: D(3), custoTotal: D(150) }),
    ]);
    expect(custos.get(1)!.toString()).toBe("0.0475");
  });

  it("cada insumo com o seu", () => {
    const custos = custoAprendidoPorInsumo([
      linha(),
      linha({ insumoId: 2, fatorConversao: D(2000), custoTotal: D(60) }),
    ]);
    expect(custos.get(1)!.toString()).toBe("0.05");
    expect(custos.get(2)!.toString()).toBe("0.03");
  });

  it("BRINDE NAO ENTRA: zero afirmaria que o insumo sai de graca", () => {
    expect(custoAprendidoPorInsumo([linha({ custoTotal: D(0) })].map((l) => l)).has(1))
      .toBe(false);
  });

  it("brinde junto de linha paga nao zera a media", () => {
    const custos = custoAprendidoPorInsumo([
      linha({ custoTotal: D(50) }),
      linha({ custoTotal: D(0) }),
    ]);
    // 2.000 g por R$ 50.
    expect(custos.get(1)!.toString()).toBe("0.025");
  });

  it("lista vazia nao aprende nada", () => {
    expect(custoAprendidoPorInsumo([]).size).toBe(0);
  });
});

describe("lerCompra", () => {
  it("lê uma nota simples", () => {
    const c = lido();
    expect(c.data).toBe("2026-11-16");
    expect(c.itens).toHaveLength(1);
    expect(c.itens[0].quantidade.toString()).toBe("3");
    expect(c.itens[0].fatorConversao.toString()).toBe("4200");
    expect(c.itens[0].custoTotal.toString()).toBe("60");
    expect(c.fornecedorId).toBeNull();
    expect(c.totalInformado).toBeNull();
  });

  describe("data", () => {
    it("exige data", () => {
      expect(erro({ data: undefined })).toMatch(/data da compra/i);
      expect(erro({ data: "" })).toMatch(/data da compra/i);
      expect(erro({ data: "16/11/2026" })).toMatch(/AAAA-MM-DD/);
    });

    it("recusa dia que não existe", () => {
      expect(erro({ data: "2026-02-31" })).toMatch(/AAAA-MM-DD/);
    });

    it("hoje vale", () => {
      expect(lido({ data: "2026-11-18" }).data).toBe("2026-11-18");
    });

    it("RECUSA O FUTURO: a compra de amanhã não aconteceu", () => {
      expect(erro({ data: "2026-11-19" })).toMatch(/futuro/i);
    });

    it("o limite é o dia da LOJA, não o do servidor", () => {
      // 22h em São Paulo é 01h do dia seguinte em UTC. Sem o fuso da loja,
      // a compra de hoje seria recusada como futura.
      const noiteDeSP = new Date("2026-11-19T01:00:00.000Z"); // 18/11 22h BRT
      const r = lerCompra(corpo({ data: "2026-11-18" }), noiteDeSP);
      expect(r.ok).toBe(true);
    });
  });

  describe("itens", () => {
    it("exige ao menos um", () => {
      expect(erro({ itens: [] })).toMatch(/pelo menos um item/i);
      expect(erro({ itens: undefined })).toMatch(/pelo menos um item/i);
      expect(erro({ itens: "nada" })).toMatch(/pelo menos um item/i);
    });

    it("tem teto: uma nota nao traz duzentas linhas", () => {
      const muitos = Array.from({ length: MAX_ITENS + 1 }, () => ({
        insumoId: 1, quantidade: "1", custoTotal: "1",
      }));
      expect(erro({ itens: muitos })).toMatch(/maximo/i);
      const nolimite = Array.from({ length: MAX_ITENS }, () => ({
        insumoId: 1, quantidade: "1", custoTotal: "1",
      }));
      expect(lido({ itens: nolimite }).itens).toHaveLength(MAX_ITENS);
    });

    it("NOMEIA A LINHA do problema", () => {
      expect(
        erro({
          itens: [
            { insumoId: 1, quantidade: "1", custoTotal: "10" },
            { insumoId: 2, quantidade: "0", custoTotal: "10" },
          ],
        }),
      ).toMatch(/item 2/);
    });

    it("recusa a compra INTEIRA ao primeiro problema", () => {
      // Nada de salvar seis dos sete: a nota de papel continuaria dizendo
      // sete e ninguém saberia qual faltou.
      const r = lerCompra(
        corpo({
          itens: [
            { insumoId: 1, quantidade: "1", custoTotal: "10" },
            { insumoId: 0, quantidade: "1", custoTotal: "10" },
          ],
        }),
        AGORA,
      );
      expect(r.ok).toBe(false);
    });

    it("recusa insumo inválido", () => {
      for (const id of [0, -1, "", null, undefined, "abc", 1.5]) {
        expect(erro({ itens: [{ insumoId: id, quantidade: "1", custoTotal: "1" }] }))
          .toMatch(/insumo inválido/i);
      }
    });

    it("recusa quantidade zero ou negativa", () => {
      expect(erro({ itens: [{ insumoId: 1, quantidade: "0", custoTotal: "1" }] }))
        .toMatch(/quantidade/i);
      expect(erro({ itens: [{ insumoId: 1, quantidade: "-2", custoTotal: "1" }] }))
        .toMatch(/quantidade/i);
    });

    it("fator ausente vira 1: comprei na unidade base", () => {
      const c = lido({ itens: [{ insumoId: 1, quantidade: "1000", custoTotal: "50" }] });
      expect(c.itens[0].fatorConversao.toString()).toBe("1");
    });

    it("mas fator ZERO é erro, não ausência", () => {
      expect(erro({ itens: [{ insumoId: 1, quantidade: "1", fatorConversao: "0", custoTotal: "1" }] }))
        .toMatch(/embalagem/i);
    });

    it("aceita pagar zero (brinde), recusa pagar negativo", () => {
      expect(lido({ itens: [{ insumoId: 1, quantidade: "1", custoTotal: "0" }] })
        .itens[0].custoTotal.toString()).toBe("0");
      expect(erro({ itens: [{ insumoId: 1, quantidade: "1", custoTotal: "-5" }] }))
        .toMatch(/valor pago/i);
    });

    it("exige o valor pago", () => {
      expect(erro({ itens: [{ insumoId: 1, quantidade: "1" }] })).toMatch(/valor pago/i);
    });

    it("arredonda o valor pago em centavos", () => {
      expect(lido({ itens: [{ insumoId: 1, quantidade: "1", custoTotal: "12.345" }] })
        .itens[0].custoTotal.toString()).toBe("12.35");
    });

    it("DUAS LINHAS DO MESMO INSUMO são válidas: dois preços, dois lotes", () => {
      const c = lido({
        itens: [
          { insumoId: 1, quantidade: "1", custoTotal: "10" },
          { insumoId: 1, quantidade: "1", custoTotal: "12" },
        ],
      });
      expect(c.itens).toHaveLength(2);
    });

    it("validade é opcional e precisa ser um dia real", () => {
      expect(lido().itens[0].validade).toBeNull();
      expect(lido({ itens: [{ insumoId: 1, quantidade: "1", custoTotal: "1", validade: "2027-01-31" }] })
        .itens[0].validade).toBe("2027-01-31");
      expect(erro({ itens: [{ insumoId: 1, quantidade: "1", custoTotal: "1", validade: "2027-02-30" }] }))
        .toMatch(/validade/i);
    });

    it("validade PODE ser no futuro — é justamente o normal", () => {
      const r = lerCompra(
        corpo({ itens: [{ insumoId: 1, quantidade: "1", custoTotal: "1", validade: "2030-01-01" }] }),
        AGORA,
      );
      expect(r.ok).toBe(true);
    });
  });

  describe("cabeçalho", () => {
    it("fornecedor é opcional", () => {
      expect(lido({ fornecedorId: null }).fornecedorId).toBeNull();
      expect(lido({ fornecedorId: "" }).fornecedorId).toBeNull();
      expect(lido({ fornecedorId: 7 }).fornecedorId).toBe(7);
    });

    it("mas fornecedor informado e inválido é erro, não silêncio", () => {
      expect(erro({ fornecedorId: 0 })).toMatch(/fornecedor/i);
      expect(erro({ fornecedorId: "abc" })).toMatch(/fornecedor/i);
    });

    it("observação vazia é null", () => {
      expect(lido({ observacao: "   " }).observacao).toBeNull();
      expect(lido({ observacao: " nota 123 " }).observacao).toBe("nota 123");
    });

    it("total da nota é opcional", () => {
      expect(lido().totalInformado).toBeNull();
      expect(lido({ totalInformado: "72.90" }).totalInformado!.toString()).toBe("72.9");
    });

    it("total informado e ilegível é erro: conferir com lixo não é conferir", () => {
      expect(erro({ totalInformado: "abc" })).toMatch(/total/i);
      expect(erro({ totalInformado: "-1" })).toMatch(/total/i);
    });

    it("total zero é conferência válida", () => {
      expect(lido({ totalInformado: "0" }).totalInformado!.toString()).toBe("0");
    });
  });
});
