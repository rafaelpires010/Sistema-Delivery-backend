import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  conferirRecebido,
  lerDinheiro,
  lerNomeDoCliente,
  lerVenda,
  MAX_ITENS,
  MAX_NOME_DO_CLIENTE,
  totalDaVenda,
  trocoDe,
} from "./vendaDeBalcao";

const D = (n: string | number) => new Prisma.Decimal(n);

function corpo(sobre: any = {}) {
  return {
    formaPagamentoId: 1,
    itens: [{ productId: 7, quantidade: 1, complementIds: [] }],
    ...sobre,
  };
}

function lido(sobre: any = {}) {
  const r = lerVenda(corpo(sobre));
  if (!r.ok) throw new Error(`esperava sucesso, veio: ${r.erro}`);
  return r.venda;
}

function erro(sobre: any = {}) {
  const r = lerVenda(corpo(sobre));
  if (r.ok) throw new Error("esperava recusa");
  return r.erro;
}

describe("lerDinheiro", () => {
  it("aceita numero e string", () => {
    expect(lerDinheiro(38.9)?.toString()).toBe("38.9");
    expect(lerDinheiro("38.90")?.toString()).toBe("38.9");
  });

  it("recusa o que nao e numero sem explodir", () => {
    for (const bruto of ["", "abc", "1.2.3", "-5", {}, [], true, NaN]) {
      expect(lerDinheiro(bruto as unknown)).toBeNull();
    }
  });

  it("ausente e null, nao zero", () => {
    expect(lerDinheiro(null)).toBeNull();
    expect(lerDinheiro(undefined)).toBeNull();
    expect(lerDinheiro("0")?.toString()).toBe("0");
  });
});

describe("lerVenda", () => {
  it("le uma venda simples", () => {
    const v = lido();
    expect(v.formaPagamentoId).toBe(1);
    expect(v.itens).toHaveLength(1);
    expect(v.itens[0]).toEqual({ productId: 7, quantidade: 1, complementIds: [] });
    expect(v.recebido).toBeNull();
    expect(v.observacao).toBeNull();
  });

  it("exige forma de pagamento", () => {
    expect(erro({ formaPagamentoId: undefined })).toMatch(/forma de pagamento/i);
    expect(erro({ formaPagamentoId: 0 })).toMatch(/forma de pagamento/i);
    expect(erro({ formaPagamentoId: "abc" })).toMatch(/forma de pagamento/i);
  });

  it("exige ao menos um item", () => {
    expect(erro({ itens: [] })).toMatch(/pelo menos um item/i);
    expect(erro({ itens: undefined })).toMatch(/pelo menos um item/i);
    expect(erro({ itens: "nada" })).toMatch(/pelo menos um item/i);
  });

  it("tem teto de itens", () => {
    const muitos = Array.from({ length: MAX_ITENS + 1 }, () => ({
      productId: 7, quantidade: 1, complementIds: [],
    }));
    expect(erro({ itens: muitos })).toMatch(/maximo/i);
  });

  it("NOMEIA A LINHA do problema", () => {
    expect(
      erro({
        itens: [
          { productId: 7, quantidade: 1 },
          { productId: 7, quantidade: 0 },
        ],
      })
    ).toMatch(/item 2/);
  });

  it("QUANTIDADE E INTEIRA E POSITIVA: meia unidade nao se vende no balcao", () => {
    // Negativo viraria ENTRADA de estoque a partir de uma venda.
    for (const q of [0, -1, 1.5, "abc", undefined]) {
      expect(erro({ itens: [{ productId: 7, quantidade: q }] }))
        .toMatch(/quantidade/i);
    }
  });

  it("recusa produto invalido", () => {
    for (const id of [0, -1, "", null, "abc", 1.5]) {
      expect(erro({ itens: [{ productId: id, quantidade: 1 }] }))
        .toMatch(/produto invalido/i);
    }
  });

  it("opcoes sao opcionais e viram lista vazia", () => {
    expect(lido({ itens: [{ productId: 7, quantidade: 1 }] }).itens[0].complementIds)
      .toEqual([]);
  });

  it("le as opcoes escolhidas", () => {
    expect(
      lido({ itens: [{ productId: 7, quantidade: 2, complementIds: [3, 9] }] })
        .itens[0].complementIds
    ).toEqual([3, 9]);
  });

  it("recusa opcao invalida em vez de descartar em silencio", () => {
    // Descartar faria a tela mostrar bacon extra e a cozinha nao ver nada.
    expect(erro({ itens: [{ productId: 7, quantidade: 1, complementIds: [0] }] }))
      .toMatch(/opcao invalida/i);
    expect(erro({ itens: [{ productId: 7, quantidade: 1, complementIds: "x" }] }))
      .toMatch(/opcoes invalidas/i);
  });

  it("recebido e opcional", () => {
    expect(lido({ recebido: null }).recebido).toBeNull();
    expect(lido({ recebido: "" }).recebido).toBeNull();
    expect(lido({ recebido: "50" }).recebido!.toString()).toBe("50");
  });

  it("recebido ilegivel e erro, nao silencio", () => {
    expect(erro({ recebido: "abc" })).toMatch(/recebido/i);
    expect(erro({ recebido: "-10" })).toMatch(/recebido/i);
  });

  it("observacao vazia vira null", () => {
    expect(lido({ observacao: "   " }).observacao).toBeNull();
    expect(lido({ observacao: " sem cebola " }).observacao).toBe("sem cebola");
  });

  it("nome do cliente entra limpo, e vazio e null", () => {
    expect(lido().cliente).toBeNull();
    expect(lido({ cliente: "   " }).cliente).toBeNull();
    expect(lido({ cliente: "  Joao  da  esquina " }).cliente).toBe("Joao da esquina");
  });
});

describe("nome do cliente", () => {
  it("espaco repetido vira um so: o dedo no tablet repete sem querer", () => {
    expect(lerNomeDoCliente("Maria   Clara")).toBe("Maria Clara");
  });

  it("recusa caractere de controle, que a impressora termica le como comando", () => {
    const esc = String.fromCharCode(27);
    expect(lerNomeDoCliente(`Joao${esc}[2J`)).toBeNull();
    expect(lerNomeDoCliente(`Joao${String.fromCharCode(0)}`)).toBeNull();
  });

  it("corta no teto em vez de recusar: nome longo ainda e um nome", () => {
    const longo = "a".repeat(MAX_NOME_DO_CLIENTE + 20);
    expect(lerNomeDoCliente(longo)).toHaveLength(MAX_NOME_DO_CLIENTE);
  });

  it("o que nao e texto nao vira nome", () => {
    expect(lerNomeDoCliente(42)).toBeNull();
    expect(lerNomeDoCliente(null)).toBeNull();
    expect(lerNomeDoCliente(undefined)).toBeNull();
    expect(lerNomeDoCliente({ nome: "x" })).toBeNull();
  });
});

describe("total da venda", () => {
  it("soma preco vezes quantidade", () => {
    expect(
      totalDaVenda([
        { precoUnitario: D("28.90"), quantidade: 1 },
        { precoUnitario: D("5.00"), quantidade: 2 },
      ]).toString()
    ).toBe("38.9");
  });

  it("venda vazia soma zero", () => {
    expect(totalDaVenda([]).toString()).toBe("0");
  });

  it("nao herda ruido de ponto flutuante", () => {
    expect(
      totalDaVenda([
        { precoUnitario: D("0.1"), quantidade: 1 },
        { precoUnitario: D("0.2"), quantidade: 1 },
      ]).toString()
    ).toBe("0.3");
  });
});

describe("troco", () => {
  it("recebido menos total", () => {
    expect(trocoDe(D(50), D("38.90"))!.toString()).toBe("11.1");
  });

  it("SEM DINHEIRO ENTREGUE NAO HA TROCO: null, nao zero", () => {
    // Zero afirmaria que o cliente pagou o valor exato.
    expect(trocoDe(null, D("38.90"))).toBeNull();
  });

  it("valor exato da troco zero, que e um fato", () => {
    expect(trocoDe(D("38.90"), D("38.90"))!.toString()).toBe("0");
  });
});

describe("conferencia do recebido", () => {
  it("sem recebido, nada a conferir", () => {
    expect(conferirRecebido(null, D("38.90")).ok).toBe(true);
  });

  it("recebido igual ou maior passa", () => {
    expect(conferirRecebido(D("38.90"), D("38.90")).ok).toBe(true);
    expect(conferirRecebido(D(50), D("38.90")).ok).toBe(true);
  });

  it("RECEBER MENOS QUE O TOTAL E RECUSADO", () => {
    // Entraria no caixa como receita cheia e no bolso como prejuizo.
    const r = conferirRecebido(D(20), D("38.90"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.erro).toMatch(/menor que o total/i);
  });
});
