import { Request, Response, RequestHandler } from "express";
import { urlPublicaDaImagem } from "../lib/urlImagem";
import { PrismaClient } from "@prisma/client";
import { z } from "zod";

const prisma = new PrismaClient();

// Obter categorias por slug do tenant
export const getCategoriesByTenant = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;

  try {
    // Verifica se o tenant existe
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    // Busca as categorias associadas ao tenant
    const categories = await prisma.category.findMany({
      where: { id_tenant: tenant.id },
      // `id` como desempate: sem segundo criterio, duas categorias com a
      // mesma ordem voltariam a depender do plano do Postgres.
      orderBy: [{ ordem: "asc" }, { id: "asc" }],
    });

    res.json(categories);
  } catch (error) {
    console.error("Error fetching categories for tenant:", error);
    res.status(500).json({ error: "Internal Server Error" });
  } finally {
    await prisma.$disconnect();
  }
};

// Obter categorias ativas por tenant
export const getCategoriesByTenantActive = async (
  req: Request,
  res: Response
) => {
  const { tenantSlug } = req.params;

  try {
    // Verifica se o tenant existe
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    // Busca as categorias associadas ao tenant
    const categories = await prisma.category.findMany({
      where: { id_tenant: tenant.id, ativo: true },
      orderBy: [{ ordem: "asc" }, { id: "asc" }],
    });

    res.json(categories);
  } catch (error) {
    console.error("Error fetching categories for tenant:", error);
    res.status(500).json({ error: "Internal Server Error" });
  } finally {
    await prisma.$disconnect();
  }
};

// Obter uma categoria específica por ID e slug do tenant
export const getCategoryById = async (req: Request, res: Response) => {
  const { tenantSlug, categoryId } = req.params;

  try {
    // Verifica se o tenant existe
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant not found" });
    }

    // Busca a categoria específica
    const category = await prisma.category.findUnique({
      where: { id: Number(categoryId) },
    });

    if (!category || category.id_tenant !== tenant.id) {
      return res.status(404).json({ error: "Category not found" });
    }

    res.json(category);
  } catch (error) {
    console.error("Error fetching category:", error);
    res.status(500).json({ error: "Internal Server Error" });
  } finally {
    await prisma.$disconnect();
  }
};

//criar categoria

const createCategorychema = z.object({
  nome: z.string().min(1, "Nome é obrigatório"),
  id_tenant: z.number().int().positive("ID do tenant é obrigatório"),
  img: z.string().url("Imagem deve ser uma URL válida").optional(),
});

export const createCategory: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const { nome } = req.body;
  // `location` e a URL direta do S3, e o bucket e privado: responde 403
  // para o cliente. Quem serve a imagem e o CloudFront.
  const chaveDaImagem = (req.file as any)?.key;
  const img = chaveDaImagem ? urlPublicaDaImagem(chaveDaImagem) : undefined;

  // ID do tenant é passado como parâmetro da URL
  const tenantSlug = req.params.tenantSlug;

  if (!nome || !tenantSlug) {
    return res
      .status(400)
      .json({ error: "Todos os campos obrigatórios devem ser preenchidos." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    const data = {
      nome,
      id_tenant: tenant.id, // Usa o ID do tenant encontrado na URL
      img,
    };

    // Validar os dados com o schema
    const body = createCategorychema.safeParse(data);
    if (!body.success) {
      return res
        .status(400)
        .json({ error: "Dados inválidos", details: body.error.issues });
    }

    // Criar o produto
    const newProduct = await prisma.category.create({
      data: {
        nome: body.data.nome,
        id_tenant: body.data.id_tenant,
        img: body.data.img,
      },
    });

    res.status(201).json(newProduct);
  } catch (error) {
    console.error("Erro ao criar produto:", error);
    res.status(500).json({ error: "Erro ao criar produto", details: error });
  } finally {
    await prisma.$disconnect();
  }

  console.log("Dados recebidos:", req.body);
  console.log("Arquivo recebido:", req.file);
};

//editar categoria

const updateCategorySchema = z.object({
  nome: z.string().min(1, "Nome é obrigatório").optional(),
  img: z.string().url("Imagem deve ser uma URL válida").optional(),
});

export const updateCategory: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const { nome } = req.body;
  const categoryId = parseInt(req.params.categoryId, 10);
  const tenantSlug = req.params.tenantSlug;
  // `location` e a URL direta do S3, e o bucket e privado: responde 403
  // para o cliente. Quem serve a imagem e o CloudFront.
  const chaveDaImagem = (req.file as any)?.key;
  const img = chaveDaImagem ? urlPublicaDaImagem(chaveDaImagem) : undefined;

  if (isNaN(categoryId)) {
    return res.status(400).json({ error: "ID da categoria inválido." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Buscar a categoria pelo ID e verificar se pertence ao tenant
    const category = await prisma.category.findFirst({
      where: {
        id: categoryId,
        id_tenant: tenant.id,
      },
    });

    if (!category) {
      return res
        .status(404)
        .json({ error: "Categoria não encontrada ou não pertence ao tenant." });
    }

    const data = {
      nome,
      img,
    };

    // Validar os dados com o schema
    const body = updateCategorySchema.safeParse(data);
    if (!body.success) {
      return res
        .status(400)
        .json({ error: "Dados inválidos", details: body.error.issues });
    }

    // Atualizar a categoria
    const updatedCategory = await prisma.category.update({
      // `id_tenant` no `where`, e nao so o id: a trava da escrita nao pode
      // depender de a checagem acima ter sido feita.
      where: { id: categoryId, id_tenant: tenant.id },
      data: body.data,
    });

    res.status(200).json(updatedCategory);
  } catch (error) {
    console.error("Erro ao atualizar categoria:", error);
    res
      .status(500)
      .json({ error: "Erro ao atualizar categoria", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

//detelar categoria

export const deleteCategory: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const categoryId = parseInt(req.params.categoryId, 10);
  const tenantSlug = req.params.tenantSlug;

  if (isNaN(categoryId)) {
    return res.status(400).json({ error: "ID da categoria inválido." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Verificar se a categoria pertence ao tenant
    const category = await prisma.category.findFirst({
      where: {
        id: categoryId,
        id_tenant: tenant.id,
      },
    });

    if (!category) {
      return res
        .status(404)
        .json({ error: "Categoria não encontrada ou não pertence ao tenant." });
    }

    // Deletar a categoria. O `id_tenant` repete a checagem acima dentro da
    // propria escrita: apagar a categoria de outra loja seria irreversivel.
    await prisma.category.delete({
      where: { id: categoryId, id_tenant: tenant.id },
    });

    res.status(204).send(); // No content
  } catch (error) {
    console.error("Erro ao deletar categoria:", error);
    res
      .status(500)
      .json({ error: "Erro ao deletar categoria", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

//ativar/desativar categoria
export const toggleCategoryStatus: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const categoryId = parseInt(req.params.categoryId, 10);
  const tenantSlug = req.params.tenantSlug;

  if (isNaN(categoryId)) {
    return res.status(400).json({ error: "ID da categoria inválido." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Buscar a categoria e verificar se pertence ao tenant
    const category = await prisma.category.findFirst({
      where: {
        id: categoryId,
        id_tenant: tenant.id,
      },
    });

    if (!category) {
      return res.status(404).json({
        error: "Categoria não encontrada ou não pertence ao tenant.",
      });
    }

    // Alternar o status da categoria
    const updatedCategory = await prisma.category.update({
      // `id_tenant` tambem aqui: desligar a categoria do vizinho tiraria o
      // cardapio dele do ar.
      where: { id: categoryId, id_tenant: tenant.id },
      data: {
        ativo: !category.ativo, // Inverte o status atual
      },
    });

    return res.status(200).json({
      success: true,
      message: `Categoria ${
        updatedCategory.ativo ? "ativada" : "desativada"
      } com sucesso.`,
      data: updatedCategory,
    });
  } catch (error) {
    console.error("Erro ao ativar/desativar categoria:", error);
    return res.status(500).json({
      error: "Erro ao ativar/desativar categoria",
      details: error,
    });
  }
};

/**
 * Reordena as categorias do tenant.
 *
 * Recebe a lista de ids NA ORDEM desejada e grava a posicao de cada uma. A
 * lista inteira, e nao "mova a categoria X para a posicao 3": com duas
 * pessoas mexendo, posicoes relativas se embaralham, enquanto uma lista
 * completa descreve o resultado sem ambiguidade.
 *
 * Tudo numa transacao: metade das posicoes gravadas deixaria o cardapio numa
 * ordem que ninguem escolheu.
 */
export const reordenarCategorias = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { ids } = req.body as { ids?: unknown };

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: "Envie a lista de ids na ordem desejada." });
  }

  const numeros = ids.map((i) => Number(i));
  if (numeros.some((n) => !Number.isInteger(n))) {
    return res.status(400).json({ error: "A lista deve conter apenas ids." });
  }
  if (new Set(numeros).size !== numeros.length) {
    return res.status(400).json({ error: "A lista tem ids repetidos." });
  }

  try {
    const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
    if (!tenant) return res.status(404).json({ error: "Tenant not found" });

    const doTenant = await prisma.category.findMany({
      where: { id_tenant: tenant.id },
      select: { id: true },
    });
    const conhecidos = new Set(doTenant.map((c) => c.id));

    /**
     * A lista precisa cobrir TODAS as categorias da loja. Recebendo um
     * subconjunto, as de fora ficariam com a ordem antiga e poderiam colidir
     * com as novas posicoes — o cardapio sairia numa ordem que ninguem pediu.
     */
    if (numeros.some((n) => !conhecidos.has(n))) {
      return res
        .status(400)
        .json({ error: "A lista tem categoria inexistente ou de outra loja." });
    }
    if (numeros.length !== doTenant.length) {
      return res.status(409).json({
        error:
          "A lista nao cobre todas as categorias da loja. Recarregue a tela: alguma foi criada ou removida enquanto voce reordenava.",
      });
    }

    await prisma.$transaction(
      numeros.map((id, indice) =>
        prisma.category.update({
          // `id_tenant` tambem na escrita, e nao so na conferencia acima.
          where: { id, id_tenant: tenant.id },
          data: { ordem: indice + 1 },
        })
      )
    );

    const categories = await prisma.category.findMany({
      where: { id_tenant: tenant.id },
      orderBy: [{ ordem: "asc" }, { id: "asc" }],
    });
    return res.json(categories);
  } catch (error) {
    console.error("Erro ao reordenar categorias:", error);
    return res.status(500).json({ error: "Erro ao reordenar categorias." });
  }
};
