import type { PrismaClient } from "@prisma/client";
import {
  estoqueFechaCardapio,
  vendavelAgora,
} from "../estoque/estoqueFechaCardapio";

/**
 * Lê o cardápio de um tenant no formato que a sincronização com o iFood usa.
 *
 * Duas regras moram aqui, e não no montador de payload:
 *
 * 1. Produto com isComplement=true fica de fora dos itens. Ele existe para ser
 *    opção dentro de um grupo — mandar como item faria "Bacon" virar um prato
 *    na vitrine da loja.
 * 2. O `ativo` do produto sai combinado com `disponivel` QUANDO a loja deixa o
 *    estoque fechar o cardapio — o iFood so aceita um status por item, entao a
 *    combinacao tem de acontecer aqui. Loja que nao usa o estoque como semaforo
 *    manda so o `ativo`, e o item segue vendavel la como esta aqui.
 * 3. Categoria e produto inativos VÊM. Eles precisam ser enviados como
 *    UNAVAILABLE; omitir do envio não desativa nada no iFood, só deixa de
 *    atualizar algo que continua visível para o cliente.
 */

export type OpcaoLocalCatalogo = {
  id: number;
  ativo: boolean;
  /** `null` = herda o preco do produto. Ver services/cardapio/precoDaOpcao. */
  precoNoGrupo: number | null;
  produto: { id: number; nome: string; preco: number; ativo: boolean };
};

export type GrupoLocalCatalogo = {
  id: number;
  nome: string;
  ativo: boolean;
  min_escolha: number | null;
  max_escolha: number | null;
  items: OpcaoLocalCatalogo[];
};

export type ProdutoLocalCatalogo = {
  id: number;
  nome: string;
  descricao: string | null;
  preco: number;
  /**
   * Disponibilidade EFETIVA, nao a coluna Product.ativo: combina a intencao do
   * lojista com o que o estoque permite. O iFood so entende um status por
   * item, entao a combinacao acontece aqui.
   */
  ativo: boolean;
  img: string | null;
  ifoodItemId: string | null;
  ifoodImagePath: string | null;
  ifoodImagemOrigem: string | null;
  grupos: GrupoLocalCatalogo[];
};

export type CategoriaLocalCatalogo = {
  id: number;
  nome: string;
  ativo: boolean;
  ifoodCategoryId: string | null;
  produtos: ProdutoLocalCatalogo[];
};

export async function lerCatalogoLocal(
  prisma: PrismaClient,
  tenantId: number
): Promise<CategoriaLocalCatalogo[]> {
  // Lido uma vez para o catalogo inteiro: a politica e da loja, nao do item.
  const fecha = await estoqueFechaCardapio(prisma, tenantId);

  const categorias = await prisma.category.findMany({
    where: { id_tenant: tenantId },
    orderBy: { id: "asc" },
    include: {
      products: {
        where: { isComplement: false },
        orderBy: { id: "asc" },
        include: {
          // DIVERGENCIA CONHECIDA: o cardapio proprio ja filtra grupo
          // desligado (`where: { ativo: true }` em getProductsByTenantActive),
          // a sincronizacao com o iFood ainda nao. Ligar o mesmo filtro aqui
          // precisa decidir o que fazer com o grupo que ja foi publicado la —
          // remover do catalogo remoto ou so parar de atualizar — e isso e
          // uma chamada a mais na API deles, nao um `where`.
          //
          // SEGUNDA DIVERGENCIA, da mesma familia: este arquivo ordena TUDO
          // por `id` — categoria, produto, grupo e item. O cardapio proprio
          // ja nao faz isso: `Category.ordem` existe ha tempos, e agora
          // `Complements.ordem` tambem. Ou seja, a ordem publicada no iFood ja
          // diverge da ordem da loja, e vai divergir mais no dia em que o
          // lojista arrastar um grupo.
          //
          // Nao foi corrigido junto de proposito. Seguir a ordem da loja aqui
          // significa republicar o catalogo inteiro no iFood numa ordem nova,
          // e isso e decisao de quem cuida da integracao — ainda mais com o
          // worker parado no VPS. Se for para fazer, faca nos quatro niveis
          // de uma vez, nao so nos grupos, senao a divergencia so muda de
          // lugar.
          complements: {
            orderBy: { id: "asc" },
            include: {
              items: {
                orderBy: { id: "asc" },
                include: { product: true },
              },
            },
          },
        },
      },
    },
  });

  return categorias.map((c) => ({
    id: c.id,
    nome: c.nome,
    ativo: c.ativo,
    ifoodCategoryId: c.ifoodCategoryId,
    produtos: c.products.map((p) => ({
      id: p.id,
      nome: p.nome,
      descricao: p.descricao,
      preco: p.preco,
      ativo: vendavelAgora(p, fecha),
      img: p.img,
      ifoodItemId: p.ifoodItemId,
      ifoodImagePath: p.ifoodImagePath,
      ifoodImagemOrigem: p.ifoodImagemOrigem,
      grupos: p.complements.map((g) => ({
        id: g.id,
        nome: g.nome,
        ativo: g.ativo,
        min_escolha: g.min_escolha,
        max_escolha: g.max_escolha,
        items: g.items.map((o) => ({
          id: o.id,
          ativo: o.ativo,
          precoNoGrupo: o.precoNoGrupo,
          produto: {
            id: o.product.id,
            nome: o.product.nome,
            preco: o.product.preco,
            ativo: vendavelAgora(o.product, fecha),
          },
        })),
      })),
    })),
  }));
}
