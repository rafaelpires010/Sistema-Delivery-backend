import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  montarResultado,
  type EntradaDeResultado,
  type ItemVendido,
} from "./resultado";

const d = (v: string | number) => new Prisma.Decimal(v);

const item = (p: Partial<ItemVendido> = {}): ItemVendido => ({
  orderId: 1,
  nome: "Clássico",
  quantidade: 1,
  custoTotal: d("8.00"),
  custoIncompleto: false,
  origemDoCusto: "FICHA",
  ...p,
});

const entrada = (p: Partial<EntradaDeResultado> = {}): EntradaDeResultado => ({
  vendas: [{ orderId: 1, bruto: d("100.00"), taxa: d("10.00") }],
  itens: [item()],
  outrasReceitas: d(0),
  despesasFixas: d(0),
  despesasVariaveis: d(0),
  proLabore: d(0),
  comprasDeInsumo: d(0),
  ...p,
});

describe("montarResultado", () => {
  it("desce de receita bruta até lucro líquido", () => {
    const r = montarResultado(
      entrada({
        vendas: [{ orderId: 1, bruto: d("1000.00"), taxa: d("100.00") }],
        itens: [item({ custoTotal: d("300.00") })],
        despesasFixas: d("400.00"),
        despesasVariaveis: d("50.00"),
      }),
    );
    expect(r.receitaDeVendas).toBe("1000.00");
    expect(r.deducoes).toBe("100.00");
    expect(r.receitaLiquida).toBe("900.00");
    expect(r.cmv).toBe("300.00");
    expect(r.lucroBruto).toBe("600.00");
    expect(r.totalDespesas).toBe("450.00");
    expect(r.lucroLiquido).toBe("150.00");
    expect(r.margemLiquida).toBe("15.0"); // 150 / 1000
    expect(r.margemBruta).toBe("60.0");
  });

  /**
   * A linha que mais se erra: comprar 40 kg de carne não empobrece a loja,
   * troca dinheiro por estoque. Somar a compra como despesa contaria o mesmo
   * dinheiro duas vezes — uma na compra e outra no CMV da venda.
   */
  it("compra de insumo não entra no resultado, só é informada", () => {
    const r = montarResultado(
      entrada({
        vendas: [{ orderId: 1, bruto: d("1000.00"), taxa: d(0) }],
        itens: [item({ custoTotal: d("300.00") })],
        comprasDeInsumo: d("5000.00"),
      }),
    );
    expect(r.lucroLiquido).toBe("700.00");
    expect(r.comprasDeInsumo).toBe("5000.00");
  });

  /**
   * Sem nenhum custo conhecido, o "lucro" seria a receita inteira. É a
   * mesma regra do custo de produto: desconhecido não é zero.
   */
  it("item vendido sem custo conhecido deixa o lucro indisponível", () => {
    const r = montarResultado(
      entrada({ itens: [item({ custoTotal: null, origemDoCusto: null })] }),
    );
    expect(r.cmv).toBeNull();
    expect(r.lucroBruto).toBeNull();
    expect(r.lucroLiquido).toBeNull();
    expect(r.margemLiquida).toBeNull();
    expect(r.itensVendidos).toBe(1);
    expect(r.itensComCusto).toBe(0);
  });

  it("com parte dos custos conhecida, o CMV é um piso declarado", () => {
    const r = montarResultado(
      entrada({
        vendas: [{ orderId: 1, bruto: d("1000.00"), taxa: d(0) }],
        itens: [item({ custoTotal: d("300.00") }), item({ custoTotal: null })],
      }),
    );
    expect(r.cmv).toBe("300.00");
    expect(r.cmvCompleto).toBe(false);
    expect(r.itensComCusto).toBe(1);
    expect(r.itensVendidos).toBe(2);
    // O lucro sai, mas quem exibe sabe que é otimista.
    expect(r.lucroBruto).toBe("700.00");
  });

  /**
   * Mês parado: sem venda, com aluguel. Vender nada custa zero — e esconder
   * o prejuízo do aluguel seria falhar justamente no mês que importa.
   */
  it("período sem venda nenhuma mostra o prejuízo das fixas", () => {
    const r = montarResultado(
      entrada({ vendas: [], itens: [], despesasFixas: d("2500.00") }),
    );
    expect(r.cmv).toBe("0.00");
    expect(r.cmvCompleto).toBe(true);
    expect(r.lucroBruto).toBe("0.00");
    expect(r.lucroLiquido).toBe("-2500.00");
    // Sem receita não há percentual: dividir por zero não informa nada.
    expect(r.margemLiquida).toBeNull();
    expect(r.ticketMedio).toBeNull();
  });

  it("outras receitas entram depois do lucro bruto", () => {
    const r = montarResultado(
      entrada({
        vendas: [{ orderId: 1, bruto: d("1000.00"), taxa: d(0) }],
        itens: [item({ custoTotal: d("400.00") })],
        outrasReceitas: d("200.00"),
        despesasFixas: d("300.00"),
      }),
    );
    expect(r.lucroBruto).toBe("600.00");
    expect(r.lucroLiquido).toBe("500.00");
    // A margem olha a receita TOTAL, vendas mais outras.
    expect(r.margemLiquida).toBe("41.7"); // 500 / 1200
  });

  it("prejuízo aparece como prejuízo", () => {
    const r = montarResultado(
      entrada({
        vendas: [{ orderId: 1, bruto: d("1000.00"), taxa: d("270.00") }],
        itens: [item({ custoTotal: d("500.00") })],
        despesasFixas: d("400.00"),
      }),
    );
    expect(r.lucroLiquido).toBe("-170.00");
    expect(r.margemLiquida).toBe("-17.0");
  });

  /**
   * Custo conhecido mas PARCIAL: a parte que falta só pode aumentá-lo, logo
   * a margem só pode cair. Anunciar 81,9% com a mesma confiança de uma
   * margem apurada por inteiro seria o mesmo erro do CMV zero.
   */
  it("custo piso deixa o lucro declarado como teto", () => {
    const r = montarResultado(
      entrada({ itens: [item({ custoIncompleto: true })] }),
    );
    expect(r.cmvCompleto).toBe(true); // todo item tem ALGUM custo
    expect(r.cmvEhPiso).toBe(true); // mas o custo e um piso
    expect(r.lucroBruto).not.toBeNull();
  });

  it("custo inteiro não é piso", () => {
    expect(montarResultado(entrada()).cmvEhPiso).toBe(false);
  });

  it("item sem custo nenhum não torna o CMV um piso por si só", () => {
    const r = montarResultado(entrada({ itens: [item({ custoTotal: null })] }));
    expect(r.cmvCompleto).toBe(false);
    expect(r.cmvEhPiso).toBe(false);
  });

  it("diz de onde veio o custo", () => {
    expect(montarResultado(entrada()).origemDoCusto).toBe("FICHA");
    expect(
      montarResultado(entrada({ itens: [item({ origemDoCusto: "ESTOQUE" })] }))
        .origemDoCusto,
    ).toBe("ESTOQUE");
    expect(
      montarResultado(
        entrada({
          itens: [item({ origemDoCusto: "ESTOQUE" }), item({ origemDoCusto: "FICHA" })],
        }),
      ).origemDoCusto,
    ).toBe("MISTO");
  });

  it("ticket médio divide pela quantidade de pedidos", () => {
    const r = montarResultado(
      entrada({
        vendas: [
          { orderId: 1, bruto: d("30.00"), taxa: d(0) },
          { orderId: 2, bruto: d("50.00"), taxa: d(0) },
        ],
      }),
    );
    expect(r.pedidos).toBe(2);
    expect(r.ticketMedio).toBe("40.00");
  });
});

describe("o CMV em percentual", () => {
  /**
   * Sobre o faturamento BRUTO. E o unico jeito de a resposta ser comparavel
   * com os 28-35% que o setor usa como referencia.
   */
  it("mede o CMV contra o faturamento, nao contra a receita liquida", () => {
    const r = montarResultado(
      entrada({
        vendas: [{ orderId: 1, bruto: d("1000.00"), taxa: d("200.00") }],
        itens: [item({ custoTotal: d("320.00") })],
      }),
    );
    expect(r.cmvPercentual).toBe("32.0"); // 320 / 1000, e nao 320 / 800
  });

  it("outra receita no periodo não barateia o CMV", () => {
    const comum = {
      vendas: [{ orderId: 1, bruto: d("1000.00"), taxa: d(0) }],
      itens: [item({ custoTotal: d("300.00") })],
    };
    const sem = montarResultado(entrada(comum));
    const com = montarResultado(entrada({ ...comum, outrasReceitas: d("1000.00") }));
    expect(sem.cmvPercentual).toBe("30.0");
    expect(com.cmvPercentual).toBe("30.0");
  });

  it("sem custo conhecido não inventa percentual", () => {
    const r = montarResultado(entrada({ itens: [item({ custoTotal: null })] }));
    expect(r.cmv).toBeNull();
    expect(r.cmvPercentual).toBeNull();
  });

  it("sem faturamento não divide por zero", () => {
    const r = montarResultado(entrada({ vendas: [], itens: [] }));
    expect(r.cmv).toBe("0.00");
    expect(r.cmvPercentual).toBeNull();
  });
});

describe("o pró-labore", () => {
  const mes = (p: Partial<EntradaDeResultado> = {}) =>
    entrada({
      vendas: [{ orderId: 1, bruto: d("10000.00"), taxa: d(0) }],
      itens: [item({ custoTotal: d("3000.00") })],
      despesasFixas: d("4000.00"),
      ...p,
    });

  it("sai da linha de despesas e vira a sua", () => {
    const r = montarResultado(mes({ proLabore: d("2000.00") }));
    expect(r.despesasFixas).toBe("4000.00");
    expect(r.proLabore).toBe("2000.00");
  });

  /**
   * Separar e de LEITURA, nao de natureza: quem somar as linhas a mao tem
   * de chegar no total que a tela mostra.
   */
  it("continua dentro do total de despesas", () => {
    const r = montarResultado(
      mes({ proLabore: d("2000.00"), despesasVariaveis: d("500.00") }),
    );
    expect(r.totalDespesas).toBe("6500.00"); // 4000 + 500 + 2000
  });

  it("o lucro antes dele é o teto do que a loja comporta pagar", () => {
    const r = montarResultado(mes({ proLabore: d("2000.00") }));
    expect(r.lucroAntesDoProLabore).toBe("3000.00"); // 10000 - 3000 - 4000
    expect(r.lucroLiquido).toBe("1000.00");
  });

  /**
   * Tirar mais do que a loja comporta nao e um erro de digitacao, e um fato
   * sobre o mes. O numero negativo e a resposta.
   */
  it("tirar acima do teto deixa o lucro negativo, e não zero", () => {
    const r = montarResultado(mes({ proLabore: d("5000.00") }));
    expect(r.lucroAntesDoProLabore).toBe("3000.00");
    expect(r.lucroLiquido).toBe("-2000.00");
    expect(r.margemLiquida).toBe("-20.0");
  });

  it("mede a retirada contra o faturamento", () => {
    const r = montarResultado(mes({ proLabore: d("1200.00") }));
    expect(r.proLaborePercentual).toBe("12.0");
  });

  /**
   * A loja que ainda nao marcou nenhuma categoria tem de ver exatamente o
   * mesmo lucro que via antes desta funcionalidade existir.
   */
  it("zero não muda nada do que a DRE já respondia", () => {
    const r = montarResultado(mes());
    expect(r.proLabore).toBe("0.00");
    expect(r.lucroAntesDoProLabore).toBe("3000.00");
    expect(r.lucroLiquido).toBe("3000.00");
    expect(r.totalDespesas).toBe("4000.00");
  });

  it("sem CMV conhecido nenhum dos dois lucros é inventado", () => {
    const r = montarResultado(
      mes({ itens: [item({ custoTotal: null })], proLabore: d("2000.00") }),
    );
    expect(r.lucroAntesDoProLabore).toBeNull();
    expect(r.lucroLiquido).toBeNull();
    expect(r.proLabore).toBe("2000.00");
  });
});
