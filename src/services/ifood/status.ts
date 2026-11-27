/** Disponibilidade de qualquer entidade do catálogo: item, opção, grupo. */
export type StatusItem = "AVAILABLE" | "UNAVAILABLE";

export function statusDe(disponivel: boolean): StatusItem {
  return disponivel ? "AVAILABLE" : "UNAVAILABLE";
}
