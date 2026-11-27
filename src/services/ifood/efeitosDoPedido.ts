/**
 * Quais efeitos colaterais um pedido do iFood pode disparar no nosso sistema.
 *
 * Existe por causa do `isTest`: o Portal do Desenvolvedor gera pedidos de teste
 * reais na API, com itens e valores, e a homologação exige processar vários
 * deles. Sem um ponto único que decida isso, basta um call site esquecer a
 * checagem para o faturamento do lojista ganhar receita que não existe ou o
 * estoque baixar por uma venda que nunca aconteceu.
 *
 * A regra não é "ignorar pedido de teste". É "processar sem consequência
 * contábil ou de estoque" — ele precisa aparecer no painel, porque a
 * homologação manda o operador confirmar e despachar pelo seu sistema.
 */

export type PedidoIfood = {
  isTest?: boolean;
};

export type EfeitosPermitidos = {
  registraVenda: boolean;
  movimentaEstoque: boolean;
  entraNoFaturamento: boolean;
  apareceNoPainel: boolean;
};

export function efeitosDoPedido(pedido: PedidoIfood): EfeitosPermitidos {
  const teste = pedido.isTest === true;

  return {
    registraVenda: !teste,
    movimentaEstoque: !teste,
    entraNoFaturamento: !teste,
    // Nunca escondido: a homologação exige confirmar e despachar o pedido de
    // teste pelo nosso painel.
    apareceNoPainel: true,
  };
}
