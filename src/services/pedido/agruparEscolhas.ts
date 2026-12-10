import type { EscolhaDeOpcao } from "./validarEscolhas";

/**
 * Normaliza as escolhas de opcoes que chegam no corpo do pedido.
 *
 * Existem dois formatos em circulacao durante a janela de deploy (o backend
 * sobe antes da loja):
 *  - antigo: a loja repete o id para dizer "2x" (`[7, 7]` ou
 *    `[{ id: 7, product }, { id: 7, product }]`);
 *  - novo: `{ id, quantidade }`.
 * Os dois convergem aqui em `{ id, quantidade }` sem ids repetidos. Sem isso,
 * o id repetido derrubava o `findMany` (devolve uma linha para dois pedidos) e
 * violaria o unico (id_order_product, id_complement) da tabela de opcoes.
 *
 * Regras:
 *  - entrada sem id inteiro (null, objeto vazio, string...) e ignorada;
 *  - quantidade ausente = 1;
 *  - quantidade presente mas invalida (nao inteira, <= 0) torna o id inteiro
 *    quantidade 0, para `validarEscolhas` recusar o pedido. Somar a invalida
 *    com outras linhas poderia mascarar o erro (-1 + 2 = 1);
 *  - a ordem e a da primeira aparicao de cada id.
 *
 * Funcao pura: sem Prisma, sem `req`.
 */
export function agruparEscolhas(bruto: unknown[]): EscolhaDeOpcao[] {
  const porId = new Map<number, number>();

  for (const item of bruto) {
    let id: unknown;
    let quantidade: unknown = 1;
    if (typeof item === "number") {
      id = item;
    } else if (item !== null && typeof item === "object") {
      const o = item as { id?: unknown; quantidade?: unknown };
      id = o.id;
      if (o.quantidade !== undefined) quantidade = o.quantidade;
    }
    if (typeof id !== "number" || !Number.isInteger(id)) continue;

    const valida =
      typeof quantidade === "number" &&
      Number.isInteger(quantidade) &&
      quantidade > 0;
    const atual = porId.get(id);
    if (atual === 0 || !valida) {
      porId.set(id, 0);
    } else {
      porId.set(id, (atual ?? 0) + (quantidade as number));
    }
  }

  return [...porId].map(([id, quantidade]) => ({ id, quantidade }));
}
