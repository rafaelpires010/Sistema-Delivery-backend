/**
 * De quais status um pedido NAO volta.
 *
 * O CASO REAL QUE ISTO IMPEDE
 *
 * O operador abre o painel em duas abas. Cancela o pedido na aba A. A aba B
 * nao fica sabendo — ela guarda uma copia de alguns segundos atras, em que o
 * pedido ainda esta "Pendente" — e mostra o botao "Iniciar Preparo". Um
 * clique ali mandava o pedido de volta para producao, e o backend aceitava
 * sem perguntar nada.
 *
 * POR QUE RESSUSCITAR UM CANCELADO E PIOR QUE PARECE
 *
 * Nao e so a tela ficar errada. Cancelar DEVOLVE o estoque: `estornarPedido`
 * credita de volta cada insumo que a venda tinha consumido. Voltar para
 * "preparing" nao consome de novo — e nao ha onde consumir, porque o consumo
 * acontece no nascimento do pedido, nao na mudanca de status.
 *
 * O resultado e uma loja que vai preparar comida que o sistema acredita
 * ainda estar na geladeira. Se o pedido depois chega a "delivered", ele
 * entra no faturamento com CMV zero: a receita aparece, o custo nao. As
 * contas fecham, e estao todas erradas.
 *
 * POR QUE SO `cancelled`
 *
 * `delivered` e `pickup_completed` nao mexem em estoque — ele ja foi
 * consumido no nascimento do pedido. Operador que clicou "Entregue" cedo
 * demais precisa poder voltar, e deixar isso passar nao quebra invariante
 * nenhuma. Travar tudo o que e final seria mais simples de escrever e pior
 * de operar.
 */

/** Daqui nao se sai. Ver o bloco acima para o porque de ser so este. */
const TERMINAIS = new Set<string>(["cancelled"]);

export type VeredictoDeStatus =
  | { ok: true }
  | { ok: false; motivo: string };

/**
 * O pedido pode sair de `atual` para `novo`?
 *
 * Reenviar o MESMO status passa: o painel reenvia o status corrente em
 * situacoes normais (duplo clique, retentativa de rede), e recusar isso
 * transformaria um gesto inofensivo em erro na cara do operador. Quem
 * protege contra o estorno duplicado e a constraint do banco, nao esta
 * funcao.
 */
export function mudancaDeStatusPermitida(
  atual: string,
  novo: string
): VeredictoDeStatus {
  if (atual === novo) return { ok: true };

  if (TERMINAIS.has(atual)) {
    return {
      ok: false,
      motivo:
        "Este pedido foi cancelado e nao pode voltar para a producao. " +
        "O estoque dos itens ja foi devolvido; reabri-lo faria a loja " +
        "preparar comida que o sistema conta como disponivel. Se o " +
        "cancelamento foi engano, registre um pedido novo.",
    };
  }

  return { ok: true };
}
