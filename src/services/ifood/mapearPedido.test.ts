import { describe, it, expect } from "vitest";
import { mapearPedido } from "./mapearPedido";
import pedidoReal from "./__fixtures__/pedidoPlaced.json";

/** Resolve externalCode -> id local. Aqui nenhum produto do iFood existe no nosso banco. */
const semProdutosLocais = () => null;

describe("mapearPedido", () => {
  it("nasce como received e com origem IFOOD", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.order.status).toBe("received");
    expect(m.order.origem).toBe("IFOOD");
  });

  it("propaga o isTest do payload", () => {
    // O pedido gerado pelo Portal vem com isTest true. Perder essa flag aqui
    // faz o resto do sistema tratar um teste como venda real.
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.order.isTest).toBe(true);
  });

  it("mapeia os totais para as colunas do nosso Order", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.order.subtotal).toBe(21);
    expect(m.order.shippingPrice).toBe(5);
    expect(m.order.preco).toBe(27);
  });

  it("pedido DELIVERY nao e retirada", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.order.is_retirada).toBe(false);
  });

  it("pedido TAKEOUT e retirada", () => {
    const m = mapearPedido(
      { ...(pedidoReal as any), orderType: "TAKEOUT" },
      semProdutosLocais
    );

    expect(m.order.is_retirada).toBe(true);
  });

  it("traz os itens com nome e quantidade", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.itens).toHaveLength(2);
    expect(m.itens[0].nome_produto).toBe("PRODUTO 1 - NÃO ENTREGAR - Primeiro Nível");
    expect(m.itens[0].quantidade).toBe(1);
  });

  it("o preco do item inclui complementos e customizacoes", () => {
    // O item 2 custa 5 de base, 8 de opcoes e 3 de customizacoes = 16. Usar o
    // unitPrice perderia 11 reais e a soma dos itens nao fecharia com o total
    // do pedido. Enquanto nao existir mapeamento de complemento, o valor deles
    // fica embutido no preco da linha em vez de sumir.
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.itens[1].preco_produto).toBe(16);
  });

  it("item sem produto local fica com id_produto nulo", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.itens[0].id_produto).toBeNull();
  });

  it("item com produto local recebe o id resolvido", () => {
    const m = mapearPedido(pedidoReal as any, (ext) =>
      ext === "8352" ? 42 : null
    );

    expect(m.itens[0].id_produto).toBe(42);
    expect(m.itens[1].id_produto).toBeNull();
  });

  it("monta o telefone do cliente com o ramal do localizador", () => {
    // O iFood nao entrega o telefone real: manda uma linha 0800 e um ramal
    // temporario. Guardar so o 0800 deixaria o operador sem como ligar.
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.cliente.nome).toBe("PEDIDO DE TESTE -  RAFAEL DE OLIVEIRA PIRES");
    expect(m.cliente.telefone).toBe("0800 705 3040 ramal 28177958");
  });

  it("email do cliente fica nulo, porque o iFood nao fornece", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.cliente.email).toBeNull();
  });

  it("traz o endereco de entrega", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.endereco).toEqual({
      rua: "Rua TESTE",
      numero: "999999",
      cep: "99999999",
      bairro: "Bairro TESTE",
      cidade: "TESTE",
      estado: "XX",
      complemento: "Complemento TESTE",
    });
  });

  it("sem bloco de entrega, o endereco fica nulo", () => {
    const m = mapearPedido(
      { ...(pedidoReal as any), delivery: undefined },
      semProdutosLocais
    );

    expect(m.endereco).toBeNull();
  });

  it("traz o numero que o iFood mostra ao lojista", () => {
    // displayId e o numero curto do Gestor de Pedidos e da etiqueta. Sem ele o
    // operador teria que traduzir entre o nosso id e o do iFood toda vez que
    // precisasse conferir algo com o cliente ou com o suporte.
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.order.ifoodDisplayId).toBe("5304");
  });

  it("traz a taxa de servico e o desconto", () => {
    const m = mapearPedido(pedidoReal as any, semProdutosLocais);

    expect(m.order.taxaServico).toBe(1);
    expect(m.order.desconto).toBe(0);
  });

  it("as cinco parcelas do total fecham a conta", () => {
    // subtotal + entrega + taxa - desconto = preco. Se esta conta nao fechar,
    // a conciliacao com o extrato do iFood nunca vai bater e nao havera como
    // descobrir qual parcela ficou faltando.
    const o = mapearPedido(pedidoReal as any, semProdutosLocais).order;

    expect(o.subtotal + o.shippingPrice + o.taxaServico - o.desconto).toBe(o.preco);
  });
});
