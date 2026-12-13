import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";

/**
 * LEITURA das opcoes de um pedido, com a quantidade.
 *
 * A tabela `Order_Product_Complement` e a que sabe "2x Cremosinho"; a juncao
 * implicita legada (`_ComplementToOrder_Product`) so tem o par (opcao, linha).
 * Quem le o pedido para MOSTRAR — a comanda da cozinha, a listagem, o "pedir
 * de novo" — tem de ler a nova, senao o cliente paga 2 e a cozinha monta 1.
 *
 * O cliente Prisma gerado nesta maquina nao conhece a tabela nova (o
 * `prisma generate` nao roda aqui), entao a leitura e SQL cru, PARAMETRIZADO.
 */

export type OpcaoLida = {
  id_complement: number;
  nome: string;
  /** Unidades desta opcao POR UNIDADE DO PRODUTO — nao o total da linha. */
  quantidade: number;
  /** O preco de UMA unidade, como foi congelado no fechamento. */
  preco_unitario: number;
};

type Registro = {
  id_order_product: number;
  id_complement: number;
  nome: string;
  quantidade: number;
  preco_unitario: number;
};

/**
 * As opcoes da tabela NOVA de cada linha de pedido, por id da linha.
 *
 * Linha sem registro na tabela nova NAO aparece no mapa — e isso NAO quer
 * dizer "sem opcao": pode ser um pedido gravado pelo codigo antigo. Quem le
 * decide pela juncao legada (ver `opcoesDaLinha`).
 */
export async function opcoesPorLinha(
  idsDeLinha: number[]
): Promise<Map<number, OpcaoLida[]>> {
  const porLinha = new Map<number, OpcaoLida[]>();
  if (idsDeLinha.length === 0) return porLinha;

  const registros = await prisma.$queryRaw<Registro[]>(Prisma.sql`
    SELECT opc."id_order_product",
           opc."id_complement",
           p."nome",
           opc."quantidade",
           opc."preco_unitario"
      FROM "Order_Product_Complement" opc
      JOIN "Complement" c ON c."id" = opc."id_complement"
      JOIN "Product" p ON p."id" = c."productId"
     WHERE opc."id_order_product" IN (${Prisma.join(idsDeLinha)})
     ORDER BY opc."id"
  `);

  for (const r of registros) {
    const lista = porLinha.get(r.id_order_product) ?? [];
    lista.push({
      id_complement: r.id_complement,
      nome: r.nome,
      quantidade: Number(r.quantidade),
      preco_unitario: Number(r.preco_unitario),
    });
    porLinha.set(r.id_order_product, lista);
  }
  return porLinha;
}

/** O que da para tirar de uma opcao da juncao LEGADA. */
type OpcaoLegada = {
  id: number;
  precoNoGrupo: number | null;
  product: { nome: string; preco: number };
};

/**
 * As opcoes de UMA linha, na ordem de preferencia:
 *
 *  1. a tabela nova, com a quantidade e o preco congelados;
 *  2. a juncao legada, com quantidade 1 e o preco pela regra antiga
 *     (`precoNoGrupo ?? preco do produto`).
 *
 * A QUEDA PARA A LEGADA E OBRIGATORIA. A ordem de deploy e backup, migration,
 * codigo: entre a migration e o restart do container o codigo ANTIGO ainda
 * atende e grava so na legada. Um leitor que olhasse so a nova imprimiria a
 * comanda SEM NENHUMA OPCAO para todo pedido dessa janela. Dado ausente nao
 * pode apagar informacao que o lojista precisa ver.
 *
 * "A nova nao tem nada" e "o pedido nao tem opcao" sao coisas diferentes e
 * dao o mesmo vazio; quem decide e a legada. Linha sem opcao nenhuma tem as
 * duas vazias e sai vazia.
 */
export function opcoesDaLinha(
  novas: OpcaoLida[] | undefined,
  legadas: OpcaoLegada[]
): OpcaoLida[] {
  if (novas && novas.length > 0) return novas;
  return legadas.map((c) => ({
    id_complement: c.id,
    nome: c.product.nome,
    quantidade: 1,
    preco_unitario: c.precoNoGrupo ?? c.product.preco,
  }));
}
