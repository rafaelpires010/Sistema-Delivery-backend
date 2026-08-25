/**
 * Um insumo produzido não pode depender de si mesmo, direta ou
 * indiretamente. Sem esta checagem alguém cadastra "massa consome
 * massa" e o evento de produção fica sem significado — não existe ordem
 * possível de produzir.
 *
 * Busca em profundidade a partir dos insumos que a ficha nova consome,
 * procurando um caminho de volta ao alvo. O `visitados` também impede
 * blowup exponencial num grafo em diamante.
 */
export function detectarCiclo(
  insumoAlvo: number,
  insumosConsumidos: number[],
  grafo: Map<number, number[]>
): boolean {
  const visitados = new Set<number>();
  const pilha = [...insumosConsumidos];

  while (pilha.length > 0) {
    const atual = pilha.pop()!;
    if (atual === insumoAlvo) return true;
    if (visitados.has(atual)) continue;
    visitados.add(atual);
    pilha.push(...(grafo.get(atual) ?? []));
  }

  return false;
}
