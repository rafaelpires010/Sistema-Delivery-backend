import type { PrismaClient } from "@prisma/client";
import { lerCatalogoLocal } from "./lerCatalogoLocal";
import { mapearCategorias, type CategoriaIfood } from "./mapearCategorias";
import { montarPayloadItem, type PayloadItem } from "./montarPayloadItem";
import { idIfood } from "./idIfood";
import { statusDe } from "./status";
import { arredondarPreco } from "./preco";
import { precisaSubirImagem, subirImagemParaIfood } from "./imagemDoProduto";

/**
 * Empurra o cardápio de um tenant para a loja dele no iFood.
 *
 * Trabalha em dois modos, porque o PUT de item NÃO é idempotente: reenviar um
 * item cujas opções já existem devolve 409 "already exists" (verificado contra
 * a API). Então:
 *
 *   sem ifoodItemId  -> PUT do payload completo, e grava os ids
 *   com ifoodItemId  -> PATCH de preço e de status, que são upsert de verdade
 *
 * Categoria segue regra própria: o id dela é atribuído pelo SERVIDOR no POST,
 * não derivado como os demais. Por isso o write-back do ifoodCategoryId é
 * obrigatório — sem ele, cada sincronização criaria a categoria de novo.
 */

export type TransporteCatalogo = {
  criarCategoria: (categoria: CategoriaIfood) => Promise<{ id: string }>;
  enviarItem: (payload: PayloadItem) => Promise<void>;
  atualizarPrecoItem: (itemId: string, valor: number) => Promise<void>;
  atualizarStatusItem: (itemId: string, status: string) => Promise<void>;
};

export type ResumoSincronizacao = {
  categoriasCriadas: number;
  itensCriados: number;
  itensAtualizados: number;
  imagensEnviadas: number;
};

export async function sincronizarCatalogo(
  prisma: PrismaClient,
  transporte: TransporteCatalogo,
  tenantId: number
): Promise<ResumoSincronizacao> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { ifoodMerchantId: true },
  });
  if (!tenant?.ifoodMerchantId) {
    throw new Error(
      `Tenant ${tenantId} nao tem merchant do iFood vinculado (Tenant.ifoodMerchantId)`
    );
  }
  const merchantId = tenant.ifoodMerchantId;

  const catalogo = await lerCatalogoLocal(prisma, tenantId);
  const resumo: ResumoSincronizacao = {
    categoriasCriadas: 0,
    itensCriados: 0,
    itensAtualizados: 0,
    imagensEnviadas: 0,
  };

  // O index de cada categoria sai do mapeador, que ordena por id para o
  // cardapio nao embaralhar entre sincronizacoes.
  const mapeadas = mapearCategorias(catalogo);
  const porExternalCode = new Map(mapeadas.map((m) => [m.externalCode, m]));

  for (const categoria of catalogo) {
    let categoriaIfoodId = categoria.ifoodCategoryId;

    if (!categoriaIfoodId) {
      const payload = porExternalCode.get(String(categoria.id))!;
      const { id } = await transporte.criarCategoria(payload);
      await prisma.category.update({
        where: { id: categoria.id },
        data: { ifoodCategoryId: id },
      });
      categoriaIfoodId = id;
      resumo.categoriasCriadas++;
    }

    for (const [indice, produto] of categoria.produtos.entries()) {
      // A foto sobe antes do item, porque o payload precisa do caminho que
      // o iFood devolve. O campo imagePath NAO aceita a nossa URL: e um
      // caminho dentro do CDN deles.
      let imagePath = produto.ifoodImagePath ?? undefined;
      let imagemMudou = false;

      if (precisaSubirImagem(produto)) {
        imagePath = await subirImagemParaIfood(merchantId, produto.img!);
        await prisma.product.update({
          where: { id: produto.id },
          data: { ifoodImagePath: imagePath, ifoodImagemOrigem: produto.img },
        });
        resumo.imagensEnviadas++;
        imagemMudou = true;
      }

      // Item ja existe e a foto nao mudou: PATCH de preco e status basta, e e
      // o unico caminho idempotente (o PUT devolve 409 quando ha opcoes).
      if (produto.ifoodItemId && !imagemMudou) {
        await transporte.atualizarPrecoItem(
          produto.ifoodItemId,
          arredondarPreco(produto.preco)
        );
        await transporte.atualizarStatusItem(
          produto.ifoodItemId,
          statusDe(produto.ativo)
        );
        resumo.itensAtualizados++;
        continue;
      }

      // Criacao, ou troca de foto num item existente. Nao ha PATCH de imagem
      // na API: so o PUT completo carrega imagePath. Para item que ja tem
      // grupos de opcao isso pode devolver 409 — nesse caso a foto fica
      // gravada aqui e o proximo envio tenta de novo.
      await transporte.enviarItem(
        montarPayloadItem(merchantId, {
          produto,
          categoriaIfoodId,
          index: indice,
          grupos: produto.grupos,
          imagePath,
        })
      );
      await gravarIds(prisma, merchantId, produto);
      if (produto.ifoodItemId) resumo.itensAtualizados++;
      else resumo.itensCriados++;
    }
  }

  return resumo;
}

/**
 * Grava os ids derivados depois do envio. Eles são recalculáveis a qualquer
 * momento — o que a coluna preenchida realmente significa é "este item JÁ foi
 * criado no iFood", e é isso que decide entre PUT e PATCH na próxima vez.
 */
async function gravarIds(
  prisma: PrismaClient,
  merchantId: string,
  produto: { id: number; grupos: { id: number; items: { id: number; produto: { id: number } }[] }[] }
) {
  await prisma.product.update({
    where: { id: produto.id },
    data: {
      ifoodItemId: idIfood(merchantId, "item", produto.id),
      ifoodProductId: idIfood(merchantId, "product", produto.id),
    },
  });

  for (const grupo of produto.grupos) {
    await prisma.complements.update({
      where: { id: grupo.id },
      data: { ifoodOptionGroupId: idIfood(merchantId, "optionGroup", grupo.id) },
    });

    for (const opcao of grupo.items) {
      await prisma.complement.update({
        where: { id: opcao.id },
        data: { ifoodOptionId: idIfood(merchantId, "option", opcao.id) },
      });
      await prisma.product.update({
        where: { id: opcao.produto.id },
        data: {
          ifoodProductId: idIfood(merchantId, "product", opcao.produto.id),
        },
      });
    }
  }
}
