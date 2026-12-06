import { Request, Response } from "express";
import { PrismaClient } from "@prisma/client";
import { ExtendedRequest } from "../types/extended-request";

const prisma = new PrismaClient();

export const createVenda = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const { orderId, valor, formaPagamentoId, operadorId } = req.body;

    // Busca o userTenant do operador
    const userTenant = await prisma.userTenant.findFirst({
      where: {
        tenant: {
          slug: tenantSlug,
        },
      },
    });

    if (!userTenant) {
      return res.status(403).json({ error: "Usuário sem acesso ao tenant" });
    }

    // Verifica se o pedido existe e pertence ao tenant
    const order = await prisma.order.findFirst({
      where: {
        id: orderId,
        tenant: {
          slug: tenantSlug,
        },
      },
    });

    if (!order) {
      return res.status(404).json({ error: "Pedido não encontrado" });
    }

    // Verifica se a forma de pagamento existe e pertence ao tenant
    const formaPagamento = await prisma.formasPagamento.findFirst({
      where: {
        id: formaPagamentoId,
        tenantId: order.id_tenant,
        ativo: true,
      },
    });

    if (!formaPagamento) {
      return res.status(400).json({
        error: "Forma de pagamento não encontrada ou inativa",
      });
    }

    const result = await prisma.$transaction(async (prisma) => {
      // Gera o número da venda
      const ultimaVenda = await prisma.venda.findFirst({
        where: { tenantId: order.id_tenant },
        orderBy: { id: "desc" },
      });
      const ultimoNumero = ultimaVenda ? parseInt(ultimaVenda.nrVenda) : 0;
      const nrVenda = (ultimoNumero + 1).toString().padStart(5, "0");

      const venda = await prisma.venda.create({
        data: {
          nrVenda: nrVenda,
          tenant: {
            connect: { id: order.id_tenant },
          },
          valor,
          status: "PENDENTE",
          formaPagamento: {
            connect: { id: formaPagamento.id },
          },
          operador: operadorId
            ? {
                connect: { id: operadorId },
              }
            : undefined,
          order: {
            connect: { id: orderId },
          },
        },
        include: {
          order: true,
          formaPagamento: true,
        },
      });

      return venda;
    });

    return res.status(201).json(result);
  } catch (error) {
    console.error("Erro ao criar venda:", error);
    return res.status(500).json({
      error: "Erro ao criar venda",
      details: error,
    });
  }
};

export const alteraStatusVenda = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, vendaId } = req.params;
    const { status } = req.body;

    // Verifica se o status é válido
    const statusValidos = ["PENDENTE", "APROVADA", "CANCELADA", "ESTORNADA"];
    if (!statusValidos.includes(status)) {
      return res.status(400).json({
        error: "Status inválido",
        statusPermitidos: statusValidos,
      });
    }

    /**
     * A loja sai do SLUG, e nao da venda.
     *
     * Repetir `tenantId: venda.tenantId` no `update` nao protegeria de nada:
     * a venda acabou de ser lida com esse mesmo filtro, entao o predicado e
     * verdadeiro por construcao. Resolver a loja pelo slug primeiro da um
     * segundo dado INDEPENDENTE para cruzar — que e o que mantem a tranca
     * fechada se um dia a rota for remontada sem o middleware.
     */
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true },
    });

    if (!tenant) {
      return res.status(404).json({
        error: "Venda não encontrada",
      });
    }

    // Verifica se a venda existe e pertence ao tenant
    const venda = await prisma.venda.findFirst({
      where: {
        id: Number(vendaId),
        tenantId: tenant.id,
      },
    });

    if (!venda) {
      return res.status(404).json({
        error: "Venda não encontrada",
      });
    }

    const vendaAtualizada = await prisma.venda.update({
      where: {
        id: Number(vendaId),
        tenantId: tenant.id,
      },
      data: {
        status,
      },
      include: {
        order: {
          include: {
            products: true,
            user: {
              select: {
                nome: true,
                email: true,
              },
            },
          },
        },
        operador: {
          select: {
            user: {
              select: {
                nome: true,
              },
            },
          },
        },
        formaPagamento: true,
        tenant: true,
      },
    });

    return res.status(200).json({
      success: true,
      data: vendaAtualizada,
    });
  } catch (error) {
    console.error("Erro ao alterar status da venda:", error);
    return res.status(500).json({
      error: "Erro ao alterar status da venda",
      details: error,
    });
  }
};

export const confirmaVenda = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, orderId } = req.params;

    /**
     * O OPERADOR E QUEM CHAMA.
     *
     * O filtro saia de `decoded.id`, reparseado do header. Com o token do
     * cadastro publico, que nao carrega `id`, o Prisma 5 sem
     * `strictUndefinedChecks` descartava `userId` e o `findFirst` devolvia um
     * membro QUALQUER da loja: a venda era confirmada em nome de outra
     * pessoa, sem o chamador ter vinculo nenhum com o tenant.
     *
     * O `verifyJWT` da rota ja respondeu 401 se o token faltava ou nao valia.
     */
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({ error: "Token não fornecido" });
    }

    // Busca o userTenant do operador
    const userTenant = await prisma.userTenant.findFirst({
      where: {
        userId: chamador.id,
        tenant: {
          slug: tenantSlug,
        },
      },
    });

    if (!userTenant) {
      return res.status(403).json({ error: "Usuário sem acesso ao tenant" });
    }

    // Verifica se a venda existe e pertence ao tenant
    const venda = await prisma.venda.findFirst({
      where: {
        orderId: Number(orderId),
        tenant: {
          slug: tenantSlug,
        },
      },
    });

    if (!venda) {
      return res.status(404).json({
        error: "Venda não encontrada",
      });
    }

    // `tenantId` tambem no `where`, e nao so o pedido — e o do vinculo do
    // CHAMADOR (`userTenant`, resolvido pelo slug la em cima), que e um dado
    // independente da venda que esta sendo escrita.
    const vendaAtualizada = await prisma.venda.update({
      where: {
        orderId: Number(orderId),
        tenantId: userTenant.tenantId,
      },
      data: {
        status: "ACEITO",
        operadorId: userTenant.id,
      },
      include: {
        order: {
          include: {
            products: true,
            user: {
              select: {
                nome: true,
                email: true,
              },
            },
          },
        },
        operador: {
          select: {
            user: {
              select: {
                nome: true,
              },
            },
          },
        },
        formaPagamento: true,
        tenant: true,
      },
    });

    return res.status(200).json({
      success: true,
      data: vendaAtualizada,
    });
  } catch (error) {
    console.error("Erro ao confirmar venda:", error);
    return res.status(500).json({
      error: "Erro ao confirmar venda",
      details: error,
    });
  }
};

export const cancelarVenda = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, id } = req.params;

    // Mesmo conserto do `confirmaVenda`: o operador e o usuario que o
    // `verifyJWT` carregou do banco, nunca o `id` do payload.
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({ error: "Token não fornecido" });
    }

    // Busca o userTenant do operador
    const userTenant = await prisma.userTenant.findFirst({
      where: {
        userId: chamador.id,
        tenant: {
          slug: tenantSlug,
        },
      },
    });

    if (!userTenant) {
      return res.status(403).json({ error: "Usuário sem acesso ao tenant" });
    }

    // Verifica se a venda existe e pertence ao tenant
    const venda = await prisma.venda.findFirst({
      where: {
        id: Number(id),
        tenant: {
          slug: tenantSlug,
        },
      },
    });

    if (!venda) {
      return res.status(404).json({
        error: "Venda não encontrada",
      });
    }

    // Verifica se a venda já está cancelada
    if (venda.status === "CANCELADA") {
      return res.status(400).json({
        error: "Venda já está cancelada",
      });
    }

    // `tenantId` tambem no `where`: cancelar a venda do vizinho mexeria no
    // caixa dele. Vem do vinculo do CHAMADOR, nao da venda — assim o
    // predicado nao e verdadeiro por construcao.
    const vendaAtualizada = await prisma.venda.update({
      where: {
        id: Number(id),
        tenantId: userTenant.tenantId,
      },
      data: {
        status: "CANCELADA",
        operadorId: userTenant.id,
      },
      include: {
        order: {
          include: {
            products: true,
            user: {
              select: {
                nome: true,
                email: true,
                telefone: true,
              },
            },
          },
        },
        operador: {
          select: {
            user: {
              select: {
                nome: true,
              },
            },
          },
        },
        formaPagamento: true,
        tenant: true,
      },
    });

    return res.status(200).json({
      success: true,
      data: vendaAtualizada,
    });
  } catch (error) {
    console.error("Erro ao cancelar venda:", error);
    return res.status(500).json({
      error: "Erro ao cancelar venda",
      details: error,
    });
  }
};
