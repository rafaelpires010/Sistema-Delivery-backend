import { idIfood } from "./idIfood";
import { arredondarPreco } from "./preco";
import { precoDaOpcaoCom } from "../cardapio/precoDaOpcao";
import { statusDe, type StatusItem } from "./status";

/**
 * Monta o corpo do PUT /catalog/v2.0/merchants/{merchantId}/items.
 *
 * A API não aceita o item sozinho: um único PUT carrega `item`, `products`,
 * `optionGroups` e `options` juntos, e as quatro listas se referenciam por
 * UUID. Por isso isto é um montador só, e não um mapper por entidade —
 * separar produziria pedaços que não fecham entre si.
 *
 * Formato verificado contra a API real na loja de teste, não contra a
 * documentação.
 */

export type ProdutoLocal = {
  id: number;
  nome: string;
  descricao: string | null;
  preco: number;
  ativo: boolean;
  img: string | null;
};

export type ProdutoDaOpcao = {
  id: number;
  nome: string;
  preco: number;
  ativo: boolean;
};

export type OpcaoLocal = {
  id: number;
  ativo: boolean;
  /** `null` = herda o preco do produto. Ver services/cardapio/precoDaOpcao. */
  precoNoGrupo: number | null;
  produto: ProdutoDaOpcao;
};

export type GrupoLocal = {
  id: number;
  nome: string;
  ativo: boolean;
  min_escolha: number | null;
  max_escolha: number | null;
  items: OpcaoLocal[];
};

export type EntradaItem = {
  produto: ProdutoLocal;
  /** UUID da categoria no iFood. Esse o servidor atribui, não derivamos. */
  categoriaIfoodId: string;
  /**
   * Caminho da foto no CDN do iFood, devolvido pelo upload deles.
   * Ausente quando a foto ainda nao subiu — e ausente e o unico valor que
   * significa "nao mexa": string vazia apagaria a foto que ja esta na loja.
   */
  imagePath?: string;
  index: number;
  grupos: GrupoLocal[];
};

export type ItemIfood = {
  id: string;
  productId: string;
  categoryId: string;
  externalCode: string;
  index: number;
  status: StatusItem;
  price: { value: number };
};

export type RelacaoGrupo = {
  id: string;
  min: number;
  max: number;
  index: number;
};

export type ProductIfood = {
  id: string;
  name: string;
  externalCode: string;
  description?: string;
  imagePath?: string;
  optionGroups?: RelacaoGrupo[];
};

export type OptionGroupIfood = {
  id: string;
  name: string;
  externalCode: string;
  status: StatusItem;
  index: number;
  optionIds: string[];
};

export type OptionIfood = {
  id: string;
  productId: string;
  optionGroupId: string;
  externalCode: string;
  index: number;
  status: StatusItem;
  price: { value: number };
};

export type PayloadItem = {
  item: ItemIfood;
  products: ProductIfood[];
  optionGroups: OptionGroupIfood[];
  options: OptionIfood[];
};

export function montarPayloadItem(
  merchantId: string,
  entrada: EntradaItem
): PayloadItem {
  const { produto } = entrada;

  const productId = idIfood(merchantId, "product", produto.id);

  const optionGroups: OptionGroupIfood[] = [];
  const options: OptionIfood[] = [];
  const produtosDasOpcoes: ProductIfood[] = [];
  const relacoes: RelacaoGrupo[] = [];

  entrada.grupos.forEach((g, indiceGrupo) => {
    const grupoId = idIfood(merchantId, "optionGroup", g.id);

    g.items.forEach((o, indiceOpcao) => {
      options.push({
        id: idIfood(merchantId, "option", o.id),
        productId: idIfood(merchantId, "product", o.produto.id),
        optionGroupId: grupoId,
        externalCode: String(o.id),
        index: indiceOpcao,
        status: statusDe(o.ativo && o.produto.ativo),
        // O preco da opcao vem da ligacao, com heranca: uma opcao zerada
        // no combo precisa ir zerada para o iFood tambem, senao a loja
        // cobra no app o que nao cobra na propria vitrine.
        price: { value: arredondarPreco(precoDaOpcaoCom(o.precoNoGrupo, o.produto.preco)) },
      });

      // O nome da opcao mora no produto dela; por isso cada opcao arrasta uma
      // entrada propria em products[].
      produtosDasOpcoes.push({
        id: idIfood(merchantId, "product", o.produto.id),
        name: o.produto.nome,
        externalCode: String(o.produto.id),
      });
    });

    // Uma opcao so e selecionavel quando o Complement E o Product estao ativos.
    const selecionaveis = g.items.filter((o) => o.ativo && o.produto.ativo);

    // ATENCAO (2026-12-04): do nosso lado `min_escolha`/`max_escolha` passaram a
    // contar UNIDADES somadas (ver services/pedido/validarEscolhas.ts), e o
    // mapeamento abaixo os envia direto como `min`/`max` do iFood. A
    // documentacao publica consultada nao diz se o `min`/`max` do iFood conta
    // selecoes (opcoes distintas) ou unidades; so descreve "quantidade minima/
    // maxima de opcoes dentro do grupo". INCERTO, nao confirmado. Se contar
    // selecoes, um grupo nosso "max 2, ate 2 da mesma" e mais permissivo la do
    // que aqui (ou, ao contrario, o iFood barra 2x a mesma). Mapeamento
    // mantido como estava; confirmar na loja de teste antes de depender disso.
    relacoes.push({
      id: grupoId,
      min: g.min_escolha ?? 0,
      // Nulo no nosso schema significa escolha livre; a API exige um numero.
      // O piso de 1 e regra dela: max 0 derruba o PUT do item inteiro, nao so
      // deste grupo — e um grupo sem opcao selecionavel calcularia exatamente 0.
      max: Math.max(1, g.max_escolha ?? selecionaveis.length),
      index: indiceGrupo,
    });

    optionGroups.push({
      id: grupoId,
      name: g.nome,
      externalCode: String(g.id),
      // Grupo sem opcao selecionavel e um passo morto na compra, mesmo com o
      // grupo marcado como ativo no nosso painel.
      status: statusDe(g.ativo && selecionaveis.length > 0),
      index: indiceGrupo,
      // Obrigatorio: sem optionIds a API recusa as options do payload.
      optionIds: g.items.map((o) => idIfood(merchantId, "option", o.id)),
    });
  });

  return {
    item: {
      id: idIfood(merchantId, "item", produto.id),
      productId,
      categoryId: entrada.categoriaIfoodId,
      externalCode: String(produto.id),
      index: entrada.index,
      status: statusDe(produto.ativo),
      price: { value: arredondarPreco(produto.preco) },
    },
    products: [
      {
        id: productId,
        name: produto.nome,
        externalCode: String(produto.id),
        // description so entra quando existe: mandar null faz a API recusar.
        ...(produto.descricao ? { description: produto.descricao } : {}),
        ...(entrada.imagePath ? { imagePath: entrada.imagePath } : {}),
        ...(relacoes.length ? { optionGroups: relacoes } : {}),
      },
      ...produtosDasOpcoes,
    ],
    optionGroups,
    options,
  };
}
