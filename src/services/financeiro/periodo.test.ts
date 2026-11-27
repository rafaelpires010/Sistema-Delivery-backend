import { describe, expect, it } from "vitest";
import {
  dataDoDia,
  diaDeData,
  diaDoCaixa,
  diasEntre,
  diasNoMes,
  ehDiaValido,
  instanteDoDia,
  mesesEntre,
  primeiroDoMes,
  proximoMes,
  somarDias,
  ultimoDoMes,
} from "./periodo";

describe("diaDoCaixa", () => {
  /**
   * O caso que motivou o módulo: venda das 22h de sábado em São Paulo é
   * 01h de domingo em UTC. Cortar o instante sem deslocar o fuso jogaria o
   * faturamento de sábado para domingo.
   */
  it("venda das 22h pertence ao dia em que aconteceu no balcão", () => {
    expect(diaDoCaixa(new Date("2026-03-07T01:30:00.000Z"))).toBe("2026-03-06");
  });

  it("meia-noite UTC ainda é o dia anterior na loja", () => {
    expect(diaDoCaixa(new Date("2026-03-07T00:00:00.000Z"))).toBe("2026-03-06");
  });

  it("três da manhã UTC já virou o dia na loja", () => {
    expect(diaDoCaixa(new Date("2026-03-07T03:00:00.000Z"))).toBe("2026-03-07");
  });

  it("vira o ano junto", () => {
    expect(diaDoCaixa(new Date("2027-01-01T02:00:00.000Z"))).toBe("2026-12-31");
  });
});

describe("diaDeData", () => {
  /**
   * Coluna DATE não tem hora nem fuso. Aplicar o deslocamento aqui jogaria
   * TODO vencimento um dia para trás — o erro silencioso de misturar as
   * duas conversões.
   */
  it("não desloca fuso", () => {
    expect(diaDeData(new Date("2026-03-07T00:00:00.000Z"))).toBe("2026-03-07");
  });

  it("ida e volta preserva o dia", () => {
    expect(diaDeData(dataDoDia("2026-11-17"))).toBe("2026-11-17");
  });
});

describe("somarDias", () => {
  it("atravessa o fim do mês", () => {
    expect(somarDias("2026-01-31", 1)).toBe("2026-02-01");
  });

  it("atravessa o fim do ano", () => {
    expect(somarDias("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("anda para trás", () => {
    expect(somarDias("2026-03-01", -1)).toBe("2026-02-28");
  });

  /** D+30 do cartão é a conta mais usada do módulo. */
  it("trinta dias", () => {
    expect(somarDias("2026-01-15", 30)).toBe("2026-02-14");
  });

  it("ano bissexto tem 29 de fevereiro", () => {
    expect(somarDias("2028-02-28", 1)).toBe("2028-02-29");
  });
});

describe("limites de mês", () => {
  it("primeiro do mês", () => {
    expect(primeiroDoMes("2026-03-17")).toBe("2026-03-01");
  });

  it("último do mês varia", () => {
    expect(ultimoDoMes("2026-02-10")).toBe("2026-02-28");
    expect(ultimoDoMes("2028-02-10")).toBe("2028-02-29");
    expect(ultimoDoMes("2026-04-10")).toBe("2026-04-30");
    expect(ultimoDoMes("2026-12-01")).toBe("2026-12-31");
  });

  it("dias no mês", () => {
    expect(diasNoMes("2026-02-01")).toBe(28);
    expect(diasNoMes("2028-02-01")).toBe(29);
    expect(diasNoMes("2026-01-01")).toBe(31);
  });

  it("próximo mês vira o ano", () => {
    expect(proximoMes("2026-12-01")).toBe("2027-01-01");
    expect(proximoMes("2026-01-31")).toBe("2026-02-01");
  });
});

describe("diasEntre", () => {
  it("inclui as duas pontas", () => {
    expect(diasEntre("2026-03-01", "2026-03-03")).toEqual([
      "2026-03-01",
      "2026-03-02",
      "2026-03-03",
    ]);
  });

  it("um dia só", () => {
    expect(diasEntre("2026-03-01", "2026-03-01")).toEqual(["2026-03-01"]);
  });

  /** Query string com as datas trocadas não pode virar laço infinito. */
  it("intervalo invertido é vazio", () => {
    expect(diasEntre("2026-03-03", "2026-03-01")).toEqual([]);
  });

  it("mês inteiro de fevereiro", () => {
    expect(diasEntre("2026-02-01", "2026-02-28")).toHaveLength(28);
  });
});

describe("mesesEntre", () => {
  it("lista os meses tocados pelo intervalo", () => {
    expect(mesesEntre("2026-01-15", "2026-03-02")).toEqual([
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
    ]);
  });

  it("intervalo dentro de um mês devolve um mês", () => {
    expect(mesesEntre("2026-01-10", "2026-01-20")).toEqual(["2026-01-01"]);
  });

  it("atravessa o ano", () => {
    expect(mesesEntre("2026-12-01", "2027-01-31")).toEqual([
      "2026-12-01",
      "2027-01-01",
    ]);
  });

  it("invertido é vazio", () => {
    expect(mesesEntre("2026-03-01", "2026-01-01")).toEqual([]);
  });
});

describe("ehDiaValido", () => {
  it("aceita dia existente", () => {
    expect(ehDiaValido("2026-11-17")).toBe(true);
  });

  /** `new Date("2026-02-31")` vira 3 de março em silêncio. */
  it("recusa dia que não existe no mês", () => {
    expect(ehDiaValido("2026-02-31")).toBe(false);
    expect(ehDiaValido("2026-04-31")).toBe(false);
  });

  it("recusa formato errado", () => {
    expect(ehDiaValido("17/11/2026")).toBe(false);
    expect(ehDiaValido("2026-11-7")).toBe(false);
    expect(ehDiaValido("")).toBe(false);
    expect(ehDiaValido(null)).toBe(false);
    expect(ehDiaValido(20261117)).toBe(false);
  });

  it("aceita 29 de fevereiro em ano bissexto e recusa fora dele", () => {
    expect(ehDiaValido("2028-02-29")).toBe(true);
    expect(ehDiaValido("2026-02-29")).toBe(false);
  });
});

describe("instanteDoDia", () => {
  it("volta para o MESMO dia quando lido como dia de caixa", () => {
    for (const dia of ["2026-01-01", "2026-11-16", "2026-12-31"]) {
      expect(diaDoCaixa(instanteDoDia(dia))).toBe(dia);
    }
  });

  it("meia-noite UTC NAO serviria: o -3h joga para o dia anterior", () => {
    // O teste que explica a escolha do meio-dia. Se alguem "simplificar"
    // para dataDoDia, e esta linha que acusa.
    expect(diaDoCaixa(dataDoDia("2026-11-16"))).toBe("2026-11-15");
    expect(diaDoCaixa(instanteDoDia("2026-11-16"))).toBe("2026-11-16");
  });

  it("sobrevive a virada de ano e de mes", () => {
    expect(diaDoCaixa(instanteDoDia("2027-01-01"))).toBe("2027-01-01");
    expect(diaDoCaixa(instanteDoDia("2026-03-01"))).toBe("2026-03-01");
  });
});
