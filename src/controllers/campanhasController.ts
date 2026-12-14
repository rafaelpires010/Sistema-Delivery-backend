import { Request, RequestHandler, Response } from "express";
import { PrismaClient } from "@prisma/client";
import { createCampanhaSchema, updateCampanhaSchema } from "../schema/Campanha";
import { urlPublicaDaImagem } from "../lib/urlImagem";

const prisma = new PrismaClient();

export const getCampanhasByTenant: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const tenantSlug = req.params.tenantSlug;

    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      include: {
        campanhas: {
          include: {
            cupom: true,
          },
        },
      },
    });

    if (tenant) {
      res.json(tenant.campanhas);
    } else {
      res.status(404).send("Tenant não encontrado");
    }
  } catch (error) {
    console.error("Erro ao obter Cupons:", error);
    res.status(500).send("Erro ao obter Cupons");
  } finally {
    await prisma.$disconnect();
  }
};

export const getCampanhaById: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const { tenantSlug, campanhaId } = req.params;

    if (!tenantSlug || !campanhaId) {
      return res.status(400).json({ message: "Parâmetros inválidos" });
    }

    const id = parseInt(campanhaId, 10);

    if (isNaN(id)) {
      return res.status(400).json({ message: "ID da campanha inválido" });
    }

    // Buscar o campanha pelo ID e verificar se pertence ao tenant correto
    const campanha = await prisma.campanhas.findFirst({
      where: {
        id: id,
        tenant: {
          slug: tenantSlug,
        },
      },
      include: {
        cupom: true, // Inclua a relação 'cupom'
      },
    });

    if (campanha) {
      res.json(campanha);
    } else {
      res
        .status(404)
        .json({ message: "Campanha não encontrada ou não acessível" });
    }
  } catch (error) {
    console.error("Erro ao buscar campanha:", error);
    res.status(500).json({ message: "Erro interno do servidor" });
  } finally {
    await prisma.$disconnect();
  }
};

//criar campanha
export const createCampanha: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const { nome, cupomId, descricao } = req.body;
    // `location` e a URL direta do S3, e o bucket e privado: responde 403
    // para o cliente. Quem serve a imagem e o CloudFront.
    const chaveDaImagem = (req.file as any)?.key;
    const img = chaveDaImagem ? urlPublicaDaImagem(chaveDaImagem) : undefined;
    const tenantSlug = req.params.tenantSlug;

    console.log("Recebido:", { nome, descricao, cupomId, img });

    // Validação inicial
    if (!nome || !descricao || !img || typeof cupomId !== "string") {
      return res.status(400).json({
        error:
          "Todos os campos obrigatórios devem ser preenchidos corretamente.",
      });
    }

    // Converte id_cupom para número e verifica se é válido
    const idCupom = parseInt(cupomId, 10);
    if (isNaN(idCupom)) {
      return res.status(400).json({ error: "ID do cupom inválido." });
    }

    // Busca o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Verifica se o cupom pertence ao tenant
    const cupom = await prisma.cupons.findFirst({
      where: {
        id: idCupom,
        tenantId: tenant.id,
      },
    });

    if (!cupom) {
      return res
        .status(404)
        .json({ error: "Cupom não encontrado ou não pertence ao tenant." });
    }

    // Dados formatados para criação
    const data = {
      nome,
      img,
      cupomId: idCupom,
      descricao: descricao ?? "",
      ativo: true,
      tenantId: tenant.id,
    };

    // Validação do schema Zod
    const body = createCampanhaSchema.safeParse(data);
    if (!body.success) {
      return res
        .status(400)
        .json({ error: "Dados inválidos", details: body.error.issues });
    }

    // Criar a campanha
    const newCampanha = await prisma.campanhas.create({
      data: {
        nome: body.data.nome,
        img: body.data.img,
        cupomId: body.data.cupomId, // Corrigido para corresponder à tabela
        descricao: body.data.descricao,
        tenantId: body.data.tenantId, // Correção do nome
      },
    });

    res.status(201).json(newCampanha);
  } catch (error) {
    console.error("Erro ao criar campanha:", error);
    res
      .status(500)
      .json({ error: "Erro interno ao criar campanha", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

//deletar campanha
export const deleteCampanha: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const campanhaId = parseInt(req.params.campanhaId, 10);
  const tenantSlug = req.params.tenantSlug;

  if (isNaN(campanhaId)) {
    return res.status(400).json({ error: "ID da campanha inválido." });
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
    const campanha = await prisma.campanhas.findFirst({
      where: {
        id: campanhaId,
        tenantId: tenant.id,
      },
    });

    if (!campanha) {
      return res
        .status(404)
        .json({ error: "Campanha não encontrada ou não pertence ao tenant." });
    }

    // Deletar a campanha. O `tenantId` repete a checagem acima dentro da
    // propria escrita: apagar a campanha de outra loja seria irreversivel.
    await prisma.campanhas.delete({
      where: { id: campanhaId, tenantId: tenant.id },
    });

    res.status(200).json({ message: "Campanha deletada com sucesso." });
  } catch (error) {
    console.error("Erro ao deletar campanha:", error);
    res.status(500).json({ error: "Erro ao deletar campanha", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

//editar campanha
export const updateCampanha: RequestHandler = async (
  req: Request,
  res: Response
) => {
  const { nome, descricao } = req.body;
  // `location` e a URL direta do S3, e o bucket e privado: responde 403
  // para o cliente. Quem serve a imagem e o CloudFront.
  const chaveDaImagem = (req.file as any)?.key;
  const img = chaveDaImagem ? urlPublicaDaImagem(chaveDaImagem) : undefined;
  const campanhaId = parseInt(req.params.campanhaId, 10);
  const tenantSlug = req.params.tenantSlug;

  // Verificar se o ID do produto é válido
  if (isNaN(campanhaId)) {
    return res.status(400).json({ error: "ID da campanha inválido." });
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
    const campanha = await prisma.campanhas.findFirst({
      where: {
        id: campanhaId,
        tenantId: tenant.id,
      },
    });

    if (!campanha) {
      return res
        .status(404)
        .json({ error: "Campanha não encontrada ou não pertence ao tenant." });
    }

    /**
     * O cupom trocado tem de ser DESTA loja.
     *
     * `createCampanha` ja conferia isso; a edicao nao, e o id do cupom e
     * global. Apontar a campanha para o cupom do vizinho dava ao cliente
     * desta loja um desconto que sai do bolso dele.
     */
    let cupomId = campanha.cupomId;
    if (req.body.cupomId) {
      const idCupom = parseInt(req.body.cupomId as string, 10);
      if (isNaN(idCupom)) {
        return res.status(400).json({ error: "ID do cupom inválido." });
      }
      const cupom = await prisma.cupons.findFirst({
        where: { id: idCupom, tenantId: tenant.id },
        select: { id: true },
      });
      if (!cupom) {
        return res
          .status(404)
          .json({ error: "Cupom não encontrado ou não pertence ao tenant." });
      }
      cupomId = cupom.id;
    }

    // Prepara os dados para atualização
    const data = {
      nome: nome ?? campanha.nome,
      img: img ? img : campanha.img,
      descricao: descricao ?? campanha.descricao,
      cupomId,
      ativo: req.body.ativo ?? campanha.ativo,
    };

    // Validar os dados com o schema
    const body = updateCampanhaSchema.safeParse(data);
    if (!body.success) {
      return res
        .status(400)
        .json({ error: "Dados inválidos", details: body.error.issues });
    }

    // Atualizar a campanha. `tenantId` no `where`, e nao so o id: a trava
    // da escrita nao pode depender de a checagem acima ter sido feita.
    const updatedCampanha = await prisma.campanhas.update({
      where: { id: campanhaId, tenantId: tenant.id },
      data: body.data,
    });

    res.status(200).json(updatedCampanha);
  } catch (error) {
    console.error("Erro ao atualizar campanha:", error);
    res
      .status(500)
      .json({ error: "Erro ao atualizar campanha", details: error });
  } finally {
    await prisma.$disconnect();
  }
};
