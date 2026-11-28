import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  montarFluxo,
  saidasPorCategoria,
  type MovimentoDeCaixa,
} from "./fluxoDeCaixa";

let contador = 0;
const mov = (p: Partial<MovimentoDeCaixa> = {}): MovimentoDeCaixa => ({
  chave: `m${++contador}`,
  dia: "2026-03-10",
  tipo: "ENTRADA",
  origem: "VENDA",
  descricao: "Pedido",
  valor: new Prisma.Decimal("100.00"),
  realizado: true,
  categoria: null,
  fornecedor: null,
  taxa: null,
  referenciaId: null,
  emDinheiro: false,
  ...p,
});

const HOJE = "2026-03-15";

describe("montarFluxo", () => {
  it("entradas menos saídas dá o saldo do período", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-03-05", tipo: "ENTRADA", valor: new Prisma.Decimal("300") }),
        mov({ dia: "2026-03-06", tipo: "SAIDA", valor: new Prisma.Decimal("120") }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.entradas).toBe("300.00");
    expect(f.saidas).toBe("120.00");
    expect(f.saldoFinal).toBe("180.00");
  });

  /**
   * Sem o saldo inicial a linha do gráfico começaria do zero todo mês, como
   * se a loja tivesse nascido no dia 1.
   */
  it("o que aconteceu antes do período vira saldo inicial", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-02-10", tipo: "ENTRADA", valor: new Prisma.Decimal("500") }),
        mov({ dia: "2026-02-20", tipo: "SAIDA", valor: new Prisma.Decimal("200") }),
        mov({ dia: "2026-03-05", tipo: "ENTRADA", valor: new Prisma.Decimal("100") }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.saldoInicial).toBe("300.00");
    expect(f.saldoFinal).toBe("400.00");
  });

  /**
   * Realizado e previsto não se somam no mesmo número: o saldo tem de bater
   * com o extrato do banco, que é a única coisa conferível.
   */
  it("previsto fica fora do saldo e aparece à parte", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-03-05", valor: new Prisma.Decimal("100") }),
        mov({ dia: "2026-03-20", valor: new Prisma.Decimal("900"), realizado: false }),
        mov({
          dia: "2026-03-25",
          tipo: "SAIDA",
          valor: new Prisma.Decimal("250"),
          realizado: false,
        }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.saldoFinal).toBe("100.00");
    expect(f.aReceber).toBe("900.00");
    expect(f.aPagar).toBe("250.00");
    expect(f.saldoProjetado).toBe("750.00");
  });

  /** Previsto anterior ao período não entra no saldo inicial: não aconteceu. */
  it("conta em aberto do passado não vira saldo inicial", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-02-10", tipo: "SAIDA", valor: new Prisma.Decimal("400"), realizado: false }),
        mov({ dia: "2026-02-11", tipo: "ENTRADA", valor: new Prisma.Decimal("100") }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.saldoInicial).toBe("100.00");
  });

  it("o acumulado anda dia a dia a partir do saldo inicial", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-02-28", valor: new Prisma.Decimal("50") }),
        mov({ dia: "2026-03-02", valor: new Prisma.Decimal("10") }),
        mov({ dia: "2026-03-03", tipo: "SAIDA", valor: new Prisma.Decimal("30") }),
      ],
      "2026-03-01",
      "2026-03-04",
      HOJE
    );
    expect(f.dias.map((d) => [d.dia, d.saldoAcumulado])).toEqual([
      ["2026-03-01", "50.00"],
      ["2026-03-02", "60.00"],
      ["2026-03-03", "30.00"],
      ["2026-03-04", "30.00"],
    ]);
  });

  /** Depois de hoje não existe extrato, só projeção — e a tela precisa saber. */
  it("marca como projetado o que vem depois de hoje", () => {
    const f = montarFluxo([], "2026-03-14", "2026-03-17", HOJE);
    expect(f.dias.map((d) => d.projetado)).toEqual([false, false, true, true]);
  });

  it("a linha do tempo inclui o previsto, mesmo fora do saldo", () => {
    const f = montarFluxo(
      [mov({ dia: "2026-03-16", valor: new Prisma.Decimal("80"), realizado: false })],
      "2026-03-15",
      "2026-03-17",
      HOJE
    );
    expect(f.dias.map((d) => d.saldoAcumulado)).toEqual(["0.00", "80.00", "80.00"]);
    expect(f.saldoFinal).toBe("0.00");
  });

  it("dia sem movimento aparece zerado e mantém o acumulado", () => {
    const f = montarFluxo(
      [mov({ dia: "2026-03-01", valor: new Prisma.Decimal("40") })],
      "2026-03-01",
      "2026-03-03",
      HOJE
    );
    expect(f.dias[1]).toMatchObject({
      dia: "2026-03-02",
      entradas: "0.00",
      saidas: "0.00",
      saldoAcumulado: "40.00",
    });
  });

  it("soma as taxas do período", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-03-05", valor: new Prisma.Decimal("97"), taxa: new Prisma.Decimal("3") }),
        mov({ dia: "2026-03-06", valor: new Prisma.Decimal("19.71"), taxa: new Prisma.Decimal("7.29") }),
        mov({ dia: "2026-03-07", tipo: "SAIDA", valor: new Prisma.Decimal("50") }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.taxas).toBe("10.29");
  });

  it("movimento fora do período não entra em nada do período", () => {
    const f = montarFluxo(
      [mov({ dia: "2026-04-02", valor: new Prisma.Decimal("999") })],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.entradas).toBe("0.00");
    expect(f.movimentos).toHaveLength(0);
  });

  it("devolve os movimentos ordenados por dia", () => {
    const f = montarFluxo(
      [
        mov({ chave: "b", dia: "2026-03-10" }),
        mov({ chave: "a", dia: "2026-03-02" }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.movimentos.map((m) => m.chave)).toEqual(["a", "b"]);
  });

  it("período de um dia só funciona", () => {
    const f = montarFluxo(
      [mov({ dia: "2026-03-15", valor: new Prisma.Decimal("25") })],
      "2026-03-15",
      "2026-03-15",
      HOJE
    );
    expect(f.dias).toHaveLength(1);
    expect(f.saldoFinal).toBe("25.00");
  });
});

describe("saidasPorCategoria", () => {
  it("agrupa e ordena da maior para a menor", () => {
    const r = saidasPorCategoria([
      mov({ tipo: "SAIDA", categoria: "Insumos", valor: new Prisma.Decimal("100") }),
      mov({ tipo: "SAIDA", categoria: "Aluguel", valor: new Prisma.Decimal("2500") }),
      mov({ tipo: "SAIDA", categoria: "Insumos", valor: new Prisma.Decimal("400") }),
      mov({ tipo: "ENTRADA", categoria: "Vendas", valor: new Prisma.Decimal("9999") }),
    ]);
    expect(r).toEqual([
      { categoria: "Aluguel", valor: "2500.00" },
      { categoria: "Insumos", valor: "500.00" },
    ]);
  });

  /**
   * Despesa sem categoria continua sendo dinheiro que saiu: escondê-la faria
   * a soma das fatias não bater com o total de saídas.
   */
  it("sem categoria vira uma fatia, não some", () => {
    const r = saidasPorCategoria([
      mov({ tipo: "SAIDA", categoria: null, valor: new Prisma.Decimal("70") }),
    ]);
    expect(r).toEqual([{ categoria: "Sem categoria", valor: "70.00" }]);
  });
});

/**
 * O saldo da gaveta.
 *
 * Nao e um recorte do saldo total: ele acumula desde sempre (o troco de
 * ontem ainda esta la hoje) e so conta o que passou por dinheiro.
 */
describe("saldo em dinheiro", () => {
  it("soma so o que passou pela gaveta, ignorando pix e cartao", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-03-10", valor: new Prisma.Decimal("100"), emDinheiro: true }),
        mov({ dia: "2026-03-10", valor: new Prisma.Decimal("900") }), // pix
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.saldoFinal).toBe("1000.00");
    expect(f.saldoEmDinheiro).toBe("100.00");
  });

  it("saida em dinheiro baixa a gaveta", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-03-10", valor: new Prisma.Decimal("300"), emDinheiro: true }),
        mov({
          dia: "2026-03-11",
          tipo: "SAIDA",
          origem: "LANCAMENTO",
          valor: new Prisma.Decimal("50"),
          emDinheiro: true,
        }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.saldoEmDinheiro).toBe("250.00");
  });

  it("ACUMULA desde antes do periodo: o troco de ontem ainda esta na gaveta", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-01-05", valor: new Prisma.Decimal("200"), emDinheiro: true }),
        mov({ dia: "2026-03-10", valor: new Prisma.Decimal("80"), emDinheiro: true }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    // So o de marco entra em `entradas`; a gaveta tem os dois.
    expect(f.entradas).toBe("80.00");
    expect(f.saldoEmDinheiro).toBe("280.00");
  });

  it("previsto NAO entra: dinheiro que ainda nao foi recebido nao esta na gaveta", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-03-10", valor: new Prisma.Decimal("100"), emDinheiro: true }),
        mov({
          dia: "2026-03-20",
          valor: new Prisma.Decimal("500"),
          emDinheiro: true,
          realizado: false,
        }),
      ],
      "2026-03-01",
      "2026-03-31",
      HOJE
    );
    expect(f.saldoEmDinheiro).toBe("100.00");
  });

  it("nao conta o que acontece DEPOIS do fim do periodo", () => {
    const f = montarFluxo(
      [
        mov({ dia: "2026-03-10", valor: new Prisma.Decimal("100"), emDinheiro: true }),
        mov({ dia: "2026-04-02", valor: new Prisma.Decimal("70"), emDinheiro: true }),
      ],
      "2026-03-01",
      "2026-03-31",
      "2026-04-30"
    );
    expect(f.saldoEmDinheiro).toBe("100.00");
  });
});
