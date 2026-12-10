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
 * DUAS CLASSES DE ENTRADA RUIM, tratadas de forma diferente de proposito:
 *  - Item SEM id nenhum (`null`, `undefined`, `{}`, `{ quantidade: 2 }`, uma
 *    string nao numerica como item inteiro) e lixo sem intencao: ignorado,
 *    nao conta.
 *  - Item que CARREGA um id que nao da para ler como inteiro positivo
 *    (`{ id: "abc" }`, `{ id: 7.5 }`, `{ id: null }`, `{ id: 0 }`) e uma
 *    tentativa de escolher algo. Descartar em silencio criaria o pedido SEM a
 *    opcao (cliente paga menos, cozinha nao ve o que pediu). Por isso e
 *    CONTADO em `invalidas`, e o chamador recusa o pedido com 400.
 * Id em string numerica (`"7"`) e variacao real de cliente: vira 7.
 *
 * Quantidade:
 *  - ausente = 1;
 *  - presente mas invalida (nao e numero inteiro > 0: `0`, `-1`, `1.5`,
 *    `null`, `"2"`) torna o id inteiro quantidade 0, para `validarEscolhas`
 *    recusar. Somar a invalida com outras linhas mascararia o erro
 *    (-1 + 2 = 1);
 *  - a ordem e a da primeira aparicao de cada id.
 *
 * Funcao pura: sem Prisma, sem `req`.
 */
export function agruparEscolhas(bruto: unknown[]): {
  escolhas: EscolhaDeOpcao[];
  invalidas: number;
} {
  const porId = new Map<number, number>();
  let invalidas = 0;

  for (const item of bruto) {
    let idBruto: unknown;
    let quantidade: unknown = 1;
    if (typeof item === "number") {
      idBruto = item;
    } else if (typeof item === "string") {
      if (item.trim() === "" || Number.isNaN(Number(item))) continue;
      idBruto = item;
    } else if (item !== null && typeof item === "object") {
      const o = item as { id?: unknown; quantidade?: unknown };
      idBruto = o.id;
      if (o.quantidade !== undefined) quantidade = o.quantidade;
    }
    if (idBruto === undefined) continue;

    const id =
      typeof idBruto === "number"
        ? idBruto
        : typeof idBruto === "string" && idBruto.trim() !== ""
          ? Number(idBruto)
          : NaN;
    if (!Number.isInteger(id) || id <= 0) {
      invalidas++;
      continue;
    }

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

  return {
    escolhas: [...porId].map(([id, quantidade]) => ({ id, quantidade })),
    invalidas,
  };
}
