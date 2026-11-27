/**
 * String vazia ou so espaco vira `null` (ausente), nunca `""`.
 *
 * Existe por causa dos @@unique com coluna opcional: no Postgres `NULL`
 * nao colide, mas `""` colide. Dois fornecedores salvos com CNPJ em branco
 * quebrariam @@unique([tenantId, cnpj]) se o vazio virasse "".
 *
 * Nasceu inline em insumoController como `normalizarCodigo` e foi extraida
 * quando ganhou o terceiro consumidor (codigo e cnpj de Fornecedor).
 */
export function normalizarTexto(
  valor: string | null | undefined
): string | null {
  if (valor === undefined) return null;
  const limpo = valor === null ? "" : valor.trim();
  return limpo === "" ? null : limpo;
}
