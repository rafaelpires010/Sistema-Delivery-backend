import { Prisma } from "@prisma/client";

type LinhaDaVenda = {
  item: { quantidade: number };
  produto: { nome: string; preco: { toFixed(d: number): string } };
  opcoes: { id_complement: number; quantidade: number; preco_unitario: { toFixed(d: number): string } }[];
};

/**
 * Os itens da resposta da venda de balcao: o que a tela mostra e a nota imprime.
 *
 * E ENFEITE: roda DEPOIS do commit, e a venda nao depende dele. O controller
 * chama isto dentro de um try; se lancar, a resposta sai com `itens: []` em
 * vez de 500 (um 500 aqui faria o operador refazer a venda ja cobrada).
 *
 * O nome da opcao nao usa `!`: se o mapa nao a tem, cai num rotulo legivel em
 * vez de estourar `Cannot read properties of undefined`.
 */
export function montarItensDaResposta(
  linhas: LinhaDaVenda[],
  nomeDaOpcao: (idComplement: number) => string | undefined
) {
  return linhas.map(({ item, produto, opcoes }) => ({
    nome: produto.nome,
    quantidade: item.quantidade,
    preco: new Prisma.Decimal(produto.preco.toFixed(2)).toFixed(2),
    // UMA entrada por opcao distinta, nao uma por repeticao do id. A
    // quantidade e o TOTAL na linha (por unidade vezes unidades do
    // produto), o numero que a nota imprime; o preco e o de UMA unidade,
    // o mesmo que ficou congelado na tabela.
    opcoes: opcoes.map((o) => ({
      nome: nomeDaOpcao(o.id_complement) ?? `Opção ${o.id_complement}`,
      quantidade: o.quantidade * item.quantidade,
      preco: new Prisma.Decimal(o.preco_unitario.toFixed(2)).toFixed(2),
    })),
  }));
}
