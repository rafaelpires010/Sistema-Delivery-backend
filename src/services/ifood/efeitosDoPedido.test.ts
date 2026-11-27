import { describe, it, expect } from "vitest";
import { efeitosDoPedido } from "./efeitosDoPedido";

describe("efeitosDoPedido", () => {
  it("pedido real registra venda", () => {
    expect(efeitosDoPedido({ isTest: false }).registraVenda).toBe(true);
  });

  it("pedido de teste NAO registra venda", () => {
    // Durante a homologação o iFood manda vários pedidos de teste. Cada um que
    // virar Venda entra no faturamento do lojista como receita que não existe.
    expect(efeitosDoPedido({ isTest: true }).registraVenda).toBe(false);
  });

  it("pedido real movimenta estoque", () => {
    expect(efeitosDoPedido({ isTest: false }).movimentaEstoque).toBe(true);
  });

  it("pedido de teste NAO movimenta estoque", () => {
    // O pedido de teste do iFood vem com itens de verdade. Baixar estoque por
    // ele faria a contagem do lojista divergir do físico, e o estornarPedido
    // depois não teria como distinguir o que foi teste do que foi venda.
    expect(efeitosDoPedido({ isTest: true }).movimentaEstoque).toBe(false);
  });

  it("pedido real entra no faturamento", () => {
    expect(efeitosDoPedido({ isTest: false }).entraNoFaturamento).toBe(true);
  });

  it("pedido de teste NAO entra no faturamento", () => {
    expect(efeitosDoPedido({ isTest: true }).entraNoFaturamento).toBe(false);
  });

  it("pedido de teste APARECE no painel", () => {
    // A regra não é esconder: a homologação exige que o operador confirme,
    // prepare e despache o pedido de teste pelo nosso painel. Filtrar da tela
    // tornaria a própria homologação impossível de cumprir.
    expect(efeitosDoPedido({ isTest: true }).apareceNoPainel).toBe(true);
  });

  it("isTest ausente e tratado como pedido REAL", () => {
    // Ausência de flag significa flag desligada. Tratar o campo faltante como
    // teste faria uma venda legítima passar sem baixa de estoque nem registro
    // — silenciosamente, e sem ninguém perceber até a conferência do mês.
    const e = efeitosDoPedido({});

    expect(e.registraVenda).toBe(true);
    expect(e.movimentaEstoque).toBe(true);
    expect(e.entraNoFaturamento).toBe(true);
  });
});
