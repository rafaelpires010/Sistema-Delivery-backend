import { Request, RequestHandler, Response } from "express";
import { PrismaClient } from "@prisma/client";
import { createProductSchema, updateProductSchema } from "../schema/product";
import { urlPublicaDaImagem } from "../lib/urlImagem";
import { filtroDeEstoque } from "../services/estoque/estoqueFechaCardapio";

const prisma = new PrismaClient();

/**
 * Os grupos de complementos DESTA loja, ou `null` quando a lista tem algum
 * que nao e dela.
 *
 * O id do grupo e global e chega pelo CORPO da requisicao, onde o middleware
 * de rota nao alcanca. Sem esta conferencia, ligar o grupo do vizinho a um
 * produto proprio levava as opcoes e os precos dele para o cardapio publico
 * desta loja — e toda edicao que o vizinho fizesse no grupo aparecia aqui.
 *
 * Recusa a lista INTEIRA em vez de descartar o id alheio em silencio: a tela
 * mostraria tres grupos marcados e o banco guardaria dois, e o lojista so
 * descobriria pela reclamacao de um cliente. Mesma regra de
 * `definirProdutosDoGrupo`.
 */
async function gruposDaLoja(
  ids: number[],
  idTenant: number
): Promise<number[] | null> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return [];

  const grupos = await prisma.complements.findMany({
    where: { id: { in: unicos }, id_tenant: idTenant },
    select: { id: true },
  });

  return grupos.length === unicos.length ? grupos.map((g) => g.id) : null;
}

// Obter Produtos por Tenant
export const getProductsByTenant: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const tenantSlug = req.params.tenantSlug;

    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      include: {
        products: {
          include: {
            category: true, // Inclui a categoria associada ao produto
            complements: {
              // `id` como desempate: sem segundo criterio, grupos de mesma ordem
              // voltariam a depender do plano do Postgres.
              orderBy: [{ ordem: "asc" }, { id: "asc" }],
              include: {
                items: true, // Inclui os ITENS dentro de cada grupo
              },
            },
          },
        },
      },
    });

    if (tenant) {
      res.json(tenant.products);
    } else {
      res.status(404).send("Tenant não encontrado");
    }
  } catch (error) {
    console.error("Erro ao obter produtos:", error);
    res.status(500).send("Erro ao obter produtos");
  } finally {
    await prisma.$disconnect();
  }
};

// Obter Produtos ativos por Tenant
export const getProductsByTenantActive: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const tenantSlug = req.params.tenantSlug;

    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true, estoqueFechaCardapio: true },
    });

    if (!tenant) {
      res.status(404).send("Tenant nao encontrado");
      return;
    }

    // A falta de insumo so esconde o produto se a loja mandou. `disponivel`
    // segue sendo calculado e segue aparecendo no painel — aqui ele apenas
    // deixa de ter voto. Ver services/estoque/estoqueFechaCardapio.
    const semEstoqueFicaDeFora = filtroDeEstoque(tenant.estoqueFechaCardapio);

    const products = await prisma.product.findMany({
      where: {
        id_tenant: tenant.id,
        ativo: true,
        isComplement: false, // Apenas produtos principais
        ...semEstoqueFicaDeFora,
      },
      include: {
        category: true,
        complements: {
          // `id` como desempate: sem segundo criterio, grupos de mesma ordem
          // voltariam a depender do plano do Postgres.
          orderBy: [{ ordem: "asc" }, { id: "asc" }],
          // Grupo desligado nao e oferecido. O painel sempre teve o
          // interruptor, mas sem este `where` desligar nao tirava nada do
          // cardapio — o cliente seguia vendo o grupo inteiro.
          where: { ativo: true },
          include: {
            items: {
              // O adicional obedece a MESMA politica do produto. Separar os
              // dois criaria o X-Bacon na vitrine sem a opcao bacon dentro.
              where: { product: { ativo: true, ...semEstoqueFicaDeFora } },
              include: {
                product: true, // Inclui o produto vinculado ao complemento
              },
            },
          },
        },
      },
    });

    res.json(products);
  } catch (error) {
    console.error("Erro ao obter produtos:", error);
    res.status(500).send("Erro ao obter produtos");
  } finally {
    await prisma.$disconnect();
  }
};

// Obter Produto por ID
export const getProductById: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const { tenantSlug, productId } = req.params;

    if (!tenantSlug || !productId) {
      return res.status(400).json({ message: "Parâmetros inválidos" });
    }

    const id = parseInt(productId, 10);

    if (isNaN(id)) {
      return res.status(400).json({ message: "ID do produto inválido" });
    }

    // A politica de estoque e do tenant, e o `findFirst` abaixo so navega ate
    // ele por `tenant: { slug }` sem traze-lo. Por isso carregamos antes.
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true, estoqueFechaCardapio: true },
    });

    if (!tenant) {
      return res
        .status(404)
        .json({ message: "Produto não encontrado ou não acessível" });
    }

    // Mesmo criterio de getProductsByTenantActive: sem isso a pagina do
    // produto oferecia o grupo desligado e a opcao esgotada que a lista ja
    // escondia.
    const semEstoqueFicaDeFora = filtroDeEstoque(tenant.estoqueFechaCardapio);

    // Buscar o produto pelo ID e verificar se pertence ao tenant correto
    const product = await prisma.product.findFirst({
      where: {
        id: id,
        id_tenant: tenant.id,
      },
      include: {
        category: true,
        complements: {
          // `id` como desempate: sem segundo criterio, grupos de mesma ordem
          // voltariam a depender do plano do Postgres.
          orderBy: [{ ordem: "asc" }, { id: "asc" }],
          where: { ativo: true },
          include: {
            items: {
              where: { product: { ativo: true, ...semEstoqueFicaDeFora } },
              include: {
                product: {
                  include: {
                    category: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (product) {
      res.json(product);
    } else {
      res
        .status(404)
        .json({ message: "Produto não encontrado ou não acessível" });
    }
  } catch (error) {
    console.error("Erro ao buscar produto:", error);
    res.status(500).json({ message: "Erro interno do servidor" });
  } finally {
    await prisma.$disconnect();
  }
};

//criar produto
export const createProduct: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const {
    nome,
    id_category,
    preco,
    descricao,
    complementsGroupIds,
    isComplement,
    duplicarDe,
  } = req.body;
  // `location` e a URL direta do S3, e o bucket e privado: ela devolve 403
  // para o cliente. A URL que vai para Product.img e a do CloudFront,
  // montada a partir da mesma chave do objeto.
  const chaveDaImagem = (req.file as any)?.key;
  // Em try porque isto LANCA quando CLOUDFRONT_IMAGENS_URL falta — e, num
  // handler `async` do Express 4, o lance vira promessa rejeitada que nao
  // chega a nenhum middleware de erro. O resultado era o processo inteiro
  // morrendo a cada tentativa de cadastro com foto. `conferirAmbiente` na
  // partida torna isto improvavel; aqui garante uma resposta em vez de um
  // pedido pendurado.
  let img: string | undefined;
  try {
    img = chaveDaImagem ? urlPublicaDaImagem(chaveDaImagem) : undefined;
  } catch (e) {
    console.error("[produto] imagem sem URL publica:", e);
    return res.status(500).json({
      error:
        "A imagem foi enviada mas o servidor não conseguiu montar o endereço " +
        "dela. Avise o suporte: falta configuração de CDN.",
    });
  }
  const tenantSlug = req.params.tenantSlug;

  if (!nome || !id_category) {
    return res
      .status(400)
      .json({ error: "Nome e categoria são obrigatórios." });
  }

  /**
   * AUSENTE e ZERO sao coisas diferentes.
   *
   * Zero e um preco legitimo — brinde, cortesia, item que so existe como
   * complemento. Campo vazio e "esqueci", e um produto no cardapio publico a
   * R$ 0,00 por esquecimento e o acidente que esta checagem evita. Por isso a
   * presenca e exigida aqui e o VALOR e validado adiante, onde zero passa.
   *
   * `String(preco)` e nao `preco.replace`: um cliente JSON manda numero, e o
   * formulario manda texto; o segundo caso quebrava com "replace is not a
   * function" na primeira vez que alguem saisse do multipart.
   */
  const precoTexto = String(preco ?? "").trim();
  if (precoTexto === "") {
    return res
      .status(400)
      .json({ error: "Informe o preço. Use 0 se o item for gratuito." });
  }

  const idCategory = parseInt(id_category as string, 10);
  const price = parseFloat(precoTexto.replace(",", "."));
  if (Number.isNaN(price)) {
    return res.status(400).json({ error: "Preço inválido." });
  }
  const isComplementProduct = isComplement === "true" || isComplement === true;

  // Se for um produto complemento, não pode ter grupos de complementos
  if (isComplementProduct && complementsGroupIds) {
    return res.status(400).json({
      error: "Produtos complementos não podem ter grupos de complementos.",
    });
  }

  // Handle complementsGroupIds: ensure it's an array of numbers
  // A conferencia de dono vem depois, em gruposDaLoja, assim que o tenant
  // da rota estiver resolvido.
  let parsedComplementsGroupIds: number[] = [];
  if (complementsGroupIds && !isComplementProduct) {
    const ids = Array.isArray(complementsGroupIds)
      ? complementsGroupIds
      : [complementsGroupIds];
    parsedComplementsGroupIds = ids
      .map((id: string) => parseInt(id, 10))
      .filter((id: number) => !isNaN(id));
  }

  try {
    // Find the tenant by slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Check if the category belongs to the same tenant
    const category = await prisma.category.findFirst({
      where: {
        id: idCategory,
        id_tenant: tenant.id,
      },
    });

    if (!category) {
      return res
        .status(404)
        .json({ error: "Categoria não encontrada ou não pertence ao tenant." });
    }

    const gruposDoProduto = await gruposDaLoja(
      parsedComplementsGroupIds,
      tenant.id
    );
    if (gruposDoProduto === null) {
      return res.status(404).json({
        error: "Um ou mais grupos de complementos não pertencem a esta loja.",
      });
    }
    parsedComplementsGroupIds = gruposDoProduto;

    /**
     * DUPLICAR UM PRODUTO.
     *
     * O formulario carrega sozinho nome, preco, categoria, descricao e
     * complementos — sao campos que o lojista ve e edita. Duas coisas ele NAO
     * consegue levar junto, e sao justamente as caras de refazer:
     *
     *   a FOTO, que viraria um novo upload da mesma imagem;
     *   a FICHA TECNICA, que e a receita inteira, item a item.
     *
     * Por isso a duplicacao acontece aqui e nao so no formulario. O id da
     * origem e validado contra o tenant: sem isso, mandar o id de outra loja
     * copiaria a receita dela.
     */
    let origem: { img: string | null } | null = null;
    let idOrigem: number | null = null;
    if (duplicarDe !== undefined && duplicarDe !== null && duplicarDe !== "") {
      idOrigem = parseInt(String(duplicarDe), 10);
      if (Number.isNaN(idOrigem)) {
        return res.status(400).json({ error: "duplicarDe inválido." });
      }
      origem = await prisma.product.findFirst({
        where: { id: idOrigem, id_tenant: tenant.id },
        select: { img: true },
      });
      if (!origem) {
        return res
          .status(404)
          .json({ error: "Produto de origem não encontrado nesta loja." });
      }
    }

    const data = {
      nome,
      /**
       * Foto enviada vence a herdada: quem subiu um arquivo quis trocar.
       *
       * Reusar a MESMA url e seguro aqui porque nada no sistema apaga objeto
       * do S3 — excluir um produto deixa o arquivo no bucket. Dois produtos
       * apontando para a mesma foto nao quebram um ao outro.
       */
      img: img || origem?.img || null,
      id_category: idCategory,
      preco: price,
      descricao: descricao ?? "",
      id_tenant: tenant.id,
      isComplement: isComplementProduct,
    };

    // Validate data with schema
    const body = createProductSchema.safeParse(data);
    if (!body.success) {
      return res
        .status(400)
        .json({ error: "Dados inválidos", details: body.error.issues });
    }

    // Create the product
    /**
     * Produto e receita nascem JUNTOS quando ha duplicacao.
     *
     * Fora da transacao, uma falha ao copiar a ficha deixaria um produto novo
     * SEM receita — que vende sem baixar estoque, calado. Meio duplicado e
     * pior que nenhum, porque parece pronto.
     */
    const newProduct = await prisma.$transaction(async (tx) => {
      const criado = await tx.product.create({
        data: {
          ...body.data,
          ...(parsedComplementsGroupIds.length > 0 && {
            complements: {
              connect: parsedComplementsGroupIds.map((id: number) => ({ id })),
            },
          }),
        },
        include: {
          complements: {
            // `id` como desempate: sem segundo criterio, grupos de mesma ordem
            // voltariam a depender do plano do Postgres.
            orderBy: [{ ordem: "asc" }, { id: "asc" }],
            include: {
              items: {
                include: {
                  product: true,
                },
              },
            },
          },
        },
      });

      if (idOrigem !== null) {
        const ficha = await tx.fichaTecnica.findFirst({
          where: { tenantId: tenant.id, productId: idOrigem },
          include: { itens: true },
        });
        // Origem sem receita nao e erro: o produto novo simplesmente nasce
        // sem ficha, igual ao que foi copiado.
        if (ficha && ficha.itens.length > 0) {
          await tx.fichaTecnica.create({
            data: {
              tenantId: tenant.id,
              productId: criado.id,
              itens: {
                create: ficha.itens.map((i) => ({
                  insumoId: i.insumoId,
                  quantidade: i.quantidade,
                })),
              },
            },
          });
        }
      }

      return criado;
    });

    res.status(201).json(newProduct);
  } catch (error) {
    console.error("Erro ao criar produto:", error);
    res.status(500).json({ error: "Erro ao criar produto", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

//deletar produto
export const deleteProduct: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const productId = parseInt(req.params.productId, 10);
  const tenantSlug = req.params.tenantSlug;

  if (isNaN(productId)) {
    return res.status(400).json({ error: "ID do produto inválido." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Verificar se o produto pertence ao tenant
    const product = await prisma.product.findFirst({
      where: {
        id: productId,
        id_tenant: tenant.id,
      },
    });

    if (!product) {
      return res
        .status(404)
        .json({ error: "Produto não encontrado ou não pertence ao tenant." });
    }

    // Deletar o produto. O `id_tenant` repete a checagem acima dentro da
    // propria escrita: apagar o produto de outra loja seria irreversivel.
    await prisma.product.delete({
      where: { id: productId, id_tenant: tenant.id },
    });

    res.status(200).json({ message: "Produto deletado com sucesso." });
  } catch (error) {
    console.error("Erro ao deletar produto:", error);
    res.status(500).json({ error: "Erro ao deletar produto", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

//editar produto
export const updateProduct: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const {
    nome,
    id_category,
    preco,
    descricao,
    complementsGroupIds,
    isComplement,
  } = req.body;

  console.log("Dados recebidos:", req.body);
  // `location` e a URL direta do S3, e o bucket e privado: ela devolve 403
  // para o cliente. A URL que vai para Product.img e a do CloudFront,
  // montada a partir da mesma chave do objeto.
  const chaveDaImagem = (req.file as any)?.key;
  // Em try porque isto LANCA quando CLOUDFRONT_IMAGENS_URL falta — e, num
  // handler `async` do Express 4, o lance vira promessa rejeitada que nao
  // chega a nenhum middleware de erro. O resultado era o processo inteiro
  // morrendo a cada tentativa de cadastro com foto. `conferirAmbiente` na
  // partida torna isto improvavel; aqui garante uma resposta em vez de um
  // pedido pendurado.
  let img: string | undefined;
  try {
    img = chaveDaImagem ? urlPublicaDaImagem(chaveDaImagem) : undefined;
  } catch (e) {
    console.error("[produto] imagem sem URL publica:", e);
    return res.status(500).json({
      error:
        "A imagem foi enviada mas o servidor não conseguiu montar o endereço " +
        "dela. Avise o suporte: falta configuração de CDN.",
    });
  }
  const productId = parseInt(req.params.productId, 10);
  const tenantSlug = req.params.tenantSlug;
  const isComplementProduct = isComplement === "true" || isComplement === true;

  if (isNaN(productId)) {
    return res.status(400).json({ error: "ID do produto inválido." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Verificar se o produto pertence ao tenant
    const product = await prisma.product.findFirst({
      where: {
        id: productId,
        id_tenant: tenant.id,
      },
    });

    if (!product) {
      return res
        .status(404)
        .json({ error: "Produto não encontrado ou não pertence ao tenant." });
    }

    // Se for um produto complemento, não pode ter grupos de complementos
    if (isComplementProduct && complementsGroupIds) {
      return res.status(400).json({
        error: "Produtos complementos não podem ter grupos de complementos.",
      });
    }

    // Prepara os dados para atualização
    const dataToUpdate: any = {};
    if (nome) dataToUpdate.nome = nome;
    if (img) dataToUpdate.img = img;
    if (id_category) {
      const idCategoria = parseInt(id_category as string, 10);
      /**
       * A categoria tem de ser DESTA loja. A criacao ja conferia isso; a
       * edicao nao, e o id da categoria e global: mandar o id de uma
       * categoria alheia mudava a loja do produto por tabela, sumindo com
       * ele do cardapio de quem o editou.
       */
      const categoriaDaLoja = await prisma.category.findFirst({
        where: { id: idCategoria, id_tenant: tenant.id },
        select: { id: true },
      });
      if (!categoriaDaLoja) {
        return res
          .status(404)
          .json({ error: "Categoria não encontrada ou não pertence ao tenant." });
      }
      dataToUpdate.id_category = categoriaDaLoja.id;
    }
    /**
     * Ausente nao mexe; presente grava — inclusive "0", que e preco valido.
     * `if (preco)` descartava o numero 0 vindo de um cliente JSON, e
     * `preco.replace` quebrava nele por nao ser string.
     */
    if (preco !== undefined && preco !== null && String(preco).trim() !== "") {
      const novo = parseFloat(String(preco).trim().replace(",", "."));
      if (Number.isNaN(novo)) {
        return res.status(400).json({ error: "Preço inválido." });
      }
      dataToUpdate.preco = novo;
    }
    if (descricao) dataToUpdate.descricao = descricao;
    if (isComplement !== undefined)
      dataToUpdate.isComplement = isComplementProduct;

    // Lógica para atualizar os grupos de complementos
    if (complementsGroupIds !== undefined && !isComplementProduct) {
      // Converter para array se for string única
      const ids = Array.isArray(complementsGroupIds)
        ? complementsGroupIds
        : [complementsGroupIds];

      // Converter para números e filtrar inválidos
      const parsedIds = ids
        .map((id: string) => parseInt(id, 10))
        .filter((id: number) => !isNaN(id));

      const grupos = await gruposDaLoja(parsedIds, tenant.id);
      if (grupos === null) {
        return res.status(404).json({
          error: "Um ou mais grupos de complementos não pertencem a esta loja.",
        });
      }

      // Atualizar os grupos de complementos
      dataToUpdate.complements = {
        set: grupos.map((id) => ({ id })),
      };
    }

    // Validar os dados com o schema
    const body = updateProductSchema.safeParse(dataToUpdate);
    if (!body.success) {
      return res
        .status(400)
        .json({ error: "Dados inválidos", details: body.error.issues });
    }

    // Atualizar o produto no banco de dados
    const updatedProduct = await prisma.product.update({
      // `id_tenant` no `where`, e nao so o id: a trava da escrita nao pode
      // depender de a checagem acima ter sido feita.
      where: { id: productId, id_tenant: tenant.id },
      data: {
        ...body.data,
        complements: dataToUpdate.complements, // Incluir a atualização dos complementos
      },
      include: {
        complements: {
          // `id` como desempate: sem segundo criterio, grupos de mesma ordem
          // voltariam a depender do plano do Postgres.
          orderBy: [{ ordem: "asc" }, { id: "asc" }],
          include: {
            items: {
              include: {
                product: true,
              },
            },
          },
        },
      },
    });

    res.status(200).json(updatedProduct);
  } catch (error) {
    console.error("Erro ao atualizar produto:", error);
    res
      .status(500)
      .json({ error: "Erro ao atualizar produto", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

//ativar/desativar produto
export const toggleProductStatus: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const productId = parseInt(req.params.productId, 10);
  const tenantSlug = req.params.tenantSlug;

  if (isNaN(productId)) {
    return res.status(400).json({ error: "ID do produto inválido." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Buscar o produto e verificar se pertence ao tenant
    const product = await prisma.product.findFirst({
      where: {
        id: productId,
        id_tenant: tenant.id,
      },
    });

    if (!product) {
      return res.status(404).json({
        error: "Produto não encontrado ou não pertence ao tenant.",
      });
    }

    // Alternar o status do produto
    const updatedProduct = await prisma.product.update({
      // `id_tenant` tambem aqui: desligar o produto do vizinho o tiraria do
      // cardapio dele.
      where: { id: productId, id_tenant: tenant.id },
      data: {
        ativo: !product.ativo, // Inverte o status atual
      },
    });

    return res.status(200).json({
      success: true,
      message: `Produto ${
        updatedProduct.ativo ? "ativado" : "desativado"
      } com sucesso.`,
      data: updatedProduct,
    });
  } catch (error) {
    console.error("Erro ao ativar/desativar produto:", error);
    return res.status(500).json({
      error: "Erro ao ativar/desativar produto",
      details: error,
    });
  }
};
