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
 * DOIS NIVEIS, nao confundir:
 *  - O TOPO (`bruto`): `null`/`undefined` = lista vazia. Qualquer outra coisa
 *    que nao seja array e payload malformado: esta funcao devolve
 *    `invalidas: 1` sem iterar, e o CHAMADOR e quem recusa com 400 — inclusive
 *    para `""`, `{}` e boolean. Antes desta tarefa isso dava 500 (TypeError),
 *    e string e iteravel: foi assim que `"12,15"` virava as opcoes 1, 2 e 5,
 *    opcoes que o cliente nunca escolheu.
 *  - Os ELEMENTOS da lista, pela regra abaixo ("ignorado sem contar" vale so
 *    para elementos, nao para o topo).
 *
 * UMA REGRA PARA ENTRADA RUIM NOS ELEMENTOS:
 *  - IGNORADO SEM CONTAR so o que nao carrega intencao nenhuma: `null`,
 *    `undefined`, `true`/`false`, array, objeto vazio `{}`, string vazia ou
 *    so de espacos.
 *  - TODO O RESTO que nao produzir um id inteiro positivo dentro do int4
 *    (1..2147483647) e CONTADO em `invalidas`: `"abc"`, `"7abc"`, `"7.5"`,
 *    `{ id: "abc" }`, `{ id: null }`, `{ complementId: 7 }`, `{ quantidade: 2 }`,
 *    `0`, negativos, ids acima do int4. Descartar isso em silencio criaria o
 *    pedido SEM a opcao (cliente paga menos, cozinha nao ve o que pediu); o
 *    chamador recusa com 400.
 * Id em string so e aceito como digitos com espacos em volta (`" 7 "` vira 7).
 * Sem `Number()`/`parseInt` solto: hex, exponencial, `+7` e `"7abc"` nao viram id.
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
const INT4_MAX = 2147483647;

export function agruparEscolhas(bruto: unknown): {
  escolhas: EscolhaDeOpcao[];
  invalidas: number;
} {
  if (bruto === null || bruto === undefined) {
    return { escolhas: [], invalidas: 0 };
  }
  if (!Array.isArray(bruto)) {
    // Sentinela, nao contagem: `"12,15"` tem dois ids e ainda assim e 1.
    // CUIDADO: o chamador devolve este numero no corpo do 400, como
    // `details.complementosInvalidos` — nome de contagem, valor de sentinela.
    // Nao some-lo em log nem em metrica como se fossem escolhas.
    return { escolhas: [], invalidas: 1 };
  }

  // `Array.isArray` sobre `unknown` estreita para `any[]`, e ai cada `item`
  // viria como `any` — o compilador pararia de exigir o narrowing que os ramos
  // abaixo fazem. Reanotar devolve `unknown` a cada item.
  const itens: unknown[] = bruto;

  const porId = new Map<number, number>();
  let invalidas = 0;

  for (const item of itens) {
    let idBruto: unknown;
    let quantidade: unknown = 1;
    if (item === null || item === undefined || typeof item === "boolean") {
      continue;
    } else if (Array.isArray(item)) {
      continue;
    } else if (typeof item === "string") {
      if (item.trim() === "") continue;
      idBruto = item;
    } else if (typeof item === "object") {
      const o = item as { id?: unknown; quantidade?: unknown };
      if (Object.keys(o).length === 0) continue;
      idBruto = o.id;
      if (o.quantidade !== undefined) quantidade = o.quantidade;
    } else {
      idBruto = item;
    }

    const id =
      typeof idBruto === "number"
        ? idBruto
        : typeof idBruto === "string" && /^\s*\d+\s*$/.test(idBruto)
          ? Number(idBruto)
          : NaN;
    if (!Number.isInteger(id) || id <= 0 || id > INT4_MAX) {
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
