/**
 * O que é dinheiro vivo, e por que isso é uma pergunta.
 *
 * O saldo total e o saldo da gaveta são contas diferentes. Pix e cartão caem
 * na conta do banco; só a venda em dinheiro fica no caixa físico, e só ela dá
 * para conferir contando cédula no fim do dia. Misturar as duas produz um
 * número que não bate com nada: nem com o extrato do banco, nem com a gaveta.
 */

/**
 * `formasPagamento.tipo` é String livre, não enum.
 *
 * O comentário do schema diz "CREDITO, DEBITO, PIX, BOLETO, DINHEIRO", mas o
 * que está gravado em produção é minúsculo — "dinheiro", "cartao", "pix".
 * Comparar com a constante do comentário daria `false` em toda venda em
 * dinheiro, e o saldo da gaveta nasceria sempre zerado, em silêncio.
 *
 * Então a comparação é frouxa de propósito, e aceita as grafias que uma loja
 * digita: "Dinheiro", "DINHEIRO", "espécie", "especie".
 */
export function ehDinheiro(tipo: string | null | undefined): boolean {
  if (!tipo) return false;
  const limpo = tipo
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  return limpo === "dinheiro" || limpo === "especie";
}
