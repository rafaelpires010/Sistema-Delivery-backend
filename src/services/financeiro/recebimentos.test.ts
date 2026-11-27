import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  recebimentoDoPedido,
  recebimentosDosPedidos,
  regraDoPedido,
  type PedidoParaCaixa,
  type RegraDeRecebimentoLida,
} from "./recebimentos";

const pedido = (p: Partial<PedidoParaCaixa> = {}): PedidoParaCaixa => ({
  id: 1,
  preco: 100,
  status: "delivered",
  origem: "DELIVERY",
  isTest: false,
  // 19h em São Paulo = 22h UTC: dia 6 nos dois lados, sem armadilha.
  dataHora_order: new Date("2026-03-06T22:00:00.000Z"),
  formaPagamentoId: 1,
  ...p,
});

const regra = (p: Partial<RegraDeRecebimentoLida> = {}): RegraDeRecebimentoLida => ({
  escopo: "FORMA_PAGAMENTO",
  chave: "1",
  prazoDias: 30,
  taxaPercentual: new Prisma.Decimal("3.00"),
  ...p,
});

describe("regraDoPedido", () => {
  /**
   * O ponto do desenho: num pedido de iFood quem repassa é o iFood, com o
   * ciclo e a comissão dele. A forma de pagamento ali só diz como o cliente
   * pagou o iFood.
   */
  it("canal vence forma de pagamento", () => {
    const r = regraDoPedido({ origem: "IFOOD", formaPagamentoId: 1 }, [
      regra({ escopo: "FORMA_PAGAMENTO", chave: "1", prazoDias: 30 }),
      regra({ escopo: "CANAL", chave: "IFOOD", prazoDias: 14 }),
    ]);
    expect(r?.escopo).toBe("CANAL");
    expect(r?.prazoDias).toBe(14);
  });

  it("sem regra de canal, usa a da forma de pagamento", () => {
    const r = regraDoPedido({ origem: "PDV01", formaPagamentoId: 1 }, [
      regra({ escopo: "CANAL", chave: "IFOOD" }),
      regra({ escopo: "FORMA_PAGAMENTO", chave: "1", prazoDias: 30 }),
    ]);
    expect(r?.escopo).toBe("FORMA_PAGAMENTO");
  });

  it("sem regra nenhuma devolve null", () => {
    expect(regraDoPedido({ origem: "PDV01", formaPagamentoId: 9 }, [])).toBeNull();
  });
});

describe("recebimentoDoPedido", () => {
  /** Vender R$ 100 no crédito hoje é ter R$ 97 daqui a trinta dias. */
  it("desconta a taxa e adia pelo prazo", () => {
    const r = recebimentoDoPedido(pedido(), [regra()])!;
    expect(r.diaDaVenda).toBe("2026-03-06");
    expect(r.diaDoCredito).toBe("2026-04-05");
    expect(r.bruto.toString()).toBe("100");
    expect(r.taxa.toString()).toBe("3");
    expect(r.liquido.toString()).toBe("97");
  });

  /**
   * Sem regra o padrão é dinheiro na hora, sem taxa — o único padrão que
   * não inventa nada.
   */
  it("sem regra: mesmo dia, valor cheio", () => {
    const r = recebimentoDoPedido(pedido(), [])!;
    expect(r.diaDoCredito).toBe("2026-03-06");
    expect(r.liquido.toString()).toBe("100");
    expect(r.regra).toBeNull();
  });

  /**
   * A exclusão que mais engana: pedido de teste tem valor e status normais.
   * Sete dos dez pedidos desta loja são de teste.
   */
  it("pedido de teste não vira dinheiro", () => {
    expect(recebimentoDoPedido(pedido({ isTest: true }), [regra()])).toBeNull();
  });

  it("pedido cancelado não vira dinheiro", () => {
    expect(
      recebimentoDoPedido(pedido({ status: "cancelled" }), [regra()])
    ).toBeNull();
  });

  it("retirada concluída conta como venda completa", () => {
    const r = recebimentoDoPedido(pedido({ status: "pickup_completed" }), [])!;
    expect(r.concluido).toBe(true);
  });

  /** Em andamento entra, mas marcado: ainda pode cancelar. */
  it("pedido em preparo entra marcado como não concluído", () => {
    const r = recebimentoDoPedido(pedido({ status: "preparing" }), [])!;
    expect(r.concluido).toBe(false);
    expect(r.liquido.toString()).toBe("100");
  });

  /** Venda das 22h da loja pertence ao dia dela, não ao dia seguinte UTC. */
  it("venda tarde da noite não escorrega para o dia seguinte", () => {
    const r = recebimentoDoPedido(
      pedido({ dataHora_order: new Date("2026-03-07T01:30:00.000Z") }),
      []
    )!;
    expect(r.diaDaVenda).toBe("2026-03-06");
  });

  it("arredonda a taxa para centavos", () => {
    const r = recebimentoDoPedido(pedido({ preco: 36.9 }), [
      regra({ taxaPercentual: new Prisma.Decimal("3.00") }),
    ])!;
    // 36,90 x 3% = 1,107 -> 1,11
    expect(r.taxa.toString()).toBe("1.11");
    expect(r.liquido.toString()).toBe("35.79");
  });

  it("comissão de marketplace sai inteira do bruto", () => {
    const r = recebimentoDoPedido(pedido({ origem: "IFOOD", preco: 27 }), [
      regra({ escopo: "CANAL", chave: "IFOOD", prazoDias: 30, taxaPercentual: new Prisma.Decimal("27.00") }),
    ])!;
    expect(r.taxa.toString()).toBe("7.29");
    expect(r.liquido.toString()).toBe("19.71");
    expect(r.diaDoCredito).toBe("2026-04-05");
  });
});

describe("recebimentosDosPedidos", () => {
  it("filtra teste e cancelado da lista inteira", () => {
    const r = recebimentosDosPedidos(
      [
        pedido({ id: 1 }),
        pedido({ id: 2, isTest: true }),
        pedido({ id: 3, status: "cancelled" }),
        pedido({ id: 4, status: "sent" }),
      ],
      []
    );
    expect(r.map((x) => x.orderId)).toEqual([1, 4]);
  });
});
