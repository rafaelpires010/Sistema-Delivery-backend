/**
 * Corta o lixo binário do Float antes de expor o preço na vitrine do iFood.
 *
 * `preco` é Float (double) no schema, tanto no produto quanto no produto que
 * serve de complemento. Qualquer conta em cima dele — desconto, acréscimo —
 * produz valores como 30.299999999999997, que viram preço errado na loja.
 */
export function arredondarPreco(preco: number): number {
  return Math.round(preco * 100) / 100;
}
