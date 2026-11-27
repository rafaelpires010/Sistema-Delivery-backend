import { statusDe, type StatusItem } from "./status";

/**
 * Tradução das nossas categorias para as categorias do catálogo do iFood.
 *
 * Trabalha sobre a LISTA, não sobre uma categoria isolada, porque o iFood
 * ordena o cardápio por um `index` e esse índice só existe em relação às
 * outras categorias.
 */

export type CategoriaLocal = {
  id: number;
  nome: string;
  ativo: boolean;
  ifoodCategoryId: string | null;
};

export type CategoriaIfood = {
  /** Ausente na primeira sincronização; presente dali em diante. */
  id?: string;
  name: string;
  externalCode: string;
  index: number;
  status: StatusItem;
};

export function mapearCategorias(
  categorias: CategoriaLocal[]
): CategoriaIfood[] {
  // Ordem de criação: é a mais próxima do que o lojista montou, e sobretudo é
  // ESTÁVEL. Quando existir uma coluna de ordenação no nosso schema, é só a
  // chave de comparação aqui que muda.
  return categorias
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((c, index) => ({
      // A chave só entra quando há vínculo: `id: undefined` vira `"id": null`
      // no JSON, e sem id o PUT cria em vez de atualizar — a loja ganharia uma
      // seção duplicada a cada sincronização.
      ...(c.ifoodCategoryId ? { id: c.ifoodCategoryId } : {}),
      name: c.nome,
      externalCode: String(c.id),
      index,
      status: statusDe(c.ativo),
    }));
}
