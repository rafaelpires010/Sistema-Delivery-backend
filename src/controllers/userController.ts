import { Request, RequestHandler, Response, NextFunction } from "express";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import { signupSchema } from "../schema/signup";
import { ExtendedRequest } from "../types/extended-request";

const prisma = new PrismaClient();

interface TenantInput {
  tenantId: number;
  cargo: string;
}

export const findUsersWithOrders: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const tenantSlug = req.params.tenantSlug;

    if (!tenantSlug) {
      return res.status(400).json({ error: "TenantSlug é obrigatório." });
    }

    // Busca todos os pedidos do tenant, incluindo user e order_user
    const orders = await prisma.order.findMany({
      where: {
        tenant: {
          slug: tenantSlug,
        },
      },
      select: {
        preco: true,
        dataHora_order: true,
        user: {
          select: {
            id: true,
            nome: true,
            email: true,
            telefone: true,
          },
        },
        order_user: {
          select: {
            nome: true,
            email: true,
            telefone: true,
          },
        },
      },
      orderBy: { dataHora_order: "desc" },
    });

    // Monta uma lista única de clientes (por email ou telefone)
    const clientsMap = new Map();
    for (const order of orders) {
      let key,
        client,
        isCadastrado = false;
      if (order.user && order.user.email) {
        key = order.user.email;
        isCadastrado = true;
      } else if (order.user && order.user.telefone) {
        key = order.user.telefone;
        isCadastrado = true;
      } else if (order.order_user && order.order_user.email) {
        key = order.order_user.email;
      } else if (order.order_user && order.order_user.telefone) {
        key = order.order_user.telefone;
      } else {
        continue;
      }
      client = clientsMap.get(key);
      if (!client) {
        if (isCadastrado && order.user) {
          client = {
            id: order.user.id,
            nome: order.user.nome,
            email: order.user.email,
            telefone: order.user.telefone,
            tipo: "cadastrado",
            totalPedidos: 0,
            totalGasto: 0,
            ultimoPedido: null,
          };
        } else if (order.order_user) {
          client = {
            nome: order.order_user.nome,
            email: order.order_user.email,
            telefone: order.order_user.telefone,
            tipo: "convidado",
            totalPedidos: 0,
            totalGasto: 0,
            ultimoPedido: null,
          };
        } else {
          continue;
        }
      } else {
        // Se já existe e agora é cadastrado, prioriza os dados do cadastro
        if (isCadastrado && client.tipo === "convidado" && order.user) {
          client = {
            id: order.user.id,
            nome: order.user.nome,
            email: order.user.email,
            telefone: order.user.telefone,
            tipo: "cadastrado",
            totalPedidos: client.totalPedidos,
            totalGasto: client.totalGasto,
            ultimoPedido: client.ultimoPedido,
          };
        }
      }
      // Atualiza estatísticas
      client.totalPedidos += 1;
      client.totalGasto += order.preco || 0;
      if (
        !client.ultimoPedido ||
        (order.dataHora_order && order.dataHora_order > client.ultimoPedido)
      ) {
        client.ultimoPedido = order.dataHora_order;
      }
      clientsMap.set(key, client);
    }

    const clients = Array.from(clientsMap.values());
    return res.json(clients);
  } catch (error) {
    console.error("Erro ao buscar usuários com pedidos:", error);
    return res.status(500).json({ error: "Erro interno do servidor." });
  }
};

export const findUsersByLoggedUserTenants: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    /**
     * QUEM PERGUNTA E O USUARIO QUE O `verifyJWT` CARREGOU DO BANCO.
     *
     * Aqui o header era reparseado e o filtro saia de `decoded.id`. O token
     * do cadastro publico da vitrine nao carrega `id`, e o Prisma 5 sem
     * `strictUndefinedChecks` DESCARTA `where: { userId: undefined }` em vez
     * de recusar: a rota devolvia toda a tabela UserTenant da plataforma,
     * cada loja com a lista de membros (id, nome, e-mail, telefone, cargo).
     *
     * O `verifyJWT` da rota ja respondeu 401 se o token faltava ou nao valia;
     * a conferencia abaixo e so o estreitamento do tipo.
     */
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({ message: "Token não fornecido" });
    }

    // Busca todos os tenants que o usuário tem acesso
    const userTenants = await prisma.userTenant.findMany({
      where: { userId: chamador.id },
      select: {
        tenant: {
          select: {
            id: true,
            nome: true,
            img: true,
            users: {
              select: {
                user: {
                  select: {
                    id: true,
                    nome: true,
                    email: true,
                    telefone: true,
                  },
                },
                cargo: true,
                active: true,
              },
            },
          },
        },
      },
    });

    const tenantsWithUsers = userTenants.map((ut) => ({
      tenant: ut.tenant.nome,
      id: ut.tenant.id,
      img: ut.tenant.img,
      users: ut.tenant.users.map((user) => ({
        ...user.user,
        cargo: user.cargo,
        active: user.active,
      })),
    }));

    return res.json(tenantsWithUsers);
  } catch (error) {
    console.error("Erro ao buscar usuários:", error);
    return res.status(500).json({ error: "Erro interno do servidor." });
  }
};

export const createUser: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const { nome, email, telefone, senha, tenants } = req.body;

    // Valida os dados do usuário usando o schema
    const validatedData = signupSchema.safeParse({
      nome,
      email,
      telefone,
      senha,
    });

    if (!validatedData.success) {
      return res.status(400).json({
        message: "Dados inválidos",
        errors: validatedData.error.flatten().fieldErrors,
      });
    }

    /**
     * O VINCULO CONFERIDO E O DE QUEM CHAMA, nao o de quem o payload disser.
     *
     * Com `userId` descartado por vir `undefined`, este `findFirst` achava
     * QUALQUER membro da loja e o `hasAccess` ficava verdadeiro: quem se
     * cadastrou na vitrine criava conta de painel em loja alheia.
     */
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({ message: "Token não fornecido" });
    }

    // Verifica acesso a todos os tenants
    for (const tenant of tenants) {
      const hasAccess = await prisma.userTenant.findFirst({
        where: {
          userId: chamador.id,
          tenantId: Number(tenant.tenantId),
        },
      });

      if (!hasAccess) {
        return res
          .status(403)
          .json({ message: `Sem permissão para o tenant ${tenant.tenantId}` });
      }
    }

    const hashPassword = await bcrypt.hash(validatedData.data.senha, 10);

    const user = await prisma.user.create({
      data: {
        nome: validatedData.data.nome,
        email: validatedData.data.email,
        telefone: validatedData.data.telefone,
        senha: hashPassword,
        tenants: {
          create: tenants.map((tenant: TenantInput) => ({
            tenantId: Number(tenant.tenantId),
            cargo: tenant.cargo,
            active: true,
          })),
        },
      },
      include: {
        tenants: true,
      },
    });

    return res.status(201).json({
      message: "Usuário criado com sucesso",
      user: {
        id: user.id,
        nome: user.nome,
        email: user.email,
        telefone: user.telefone,
        tenants: user.tenants,
      },
    });
  } catch (error: any) {
    console.error("Erro ao criar usuário:", error);
    if (error?.code === "P2002") {
      return res.status(400).json({ message: "Email já cadastrado" });
    }
    return res.status(500).json({ message: "Erro ao criar usuário" });
  }
};

export const toggleUserStatus: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const { userId } = req.params;
    const { tenantIds } = req.body; // Array de IDs dos tenants

    if (!userId || !tenantIds?.length) {
      return res.status(400).json({
        error: "Parâmetros inválidos",
        message: "UserId e pelo menos um TenantId são obrigatórios",
      });
    }

    // Mesmo conserto das rotas acima: o vinculo conferido e o do usuario que
    // o `verifyJWT` carregou do banco. O `try/catch` em volta do `jwt.verify`
    // saiu junto — o middleware ja devolve 401 para token invalido ou
    // expirado, antes de o controller rodar.
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({
        error: "Não autorizado",
        message: "Token não fornecido",
      });
    }

    // Verifica acesso a todos os tenants
    for (const tenantId of tenantIds) {
      const hasAccess = await prisma.userTenant.findFirst({
        where: {
          userId: chamador.id,
          tenantId: Number(tenantId),
        },
      });

      if (!hasAccess) {
        return res.status(403).json({
          error: "Acesso negado",
          message: `Você não tem permissão para acessar o tenant ${tenantId}`,
        });
      }
    }

    // Busca e atualiza todos os userTenants
    const results = await Promise.all(
      tenantIds.map(async (tenantId: number) => {
        const userTenant = await prisma.userTenant.findFirst({
          where: {
            userId: Number(userId),
            tenantId: Number(tenantId),
          },
        });

        if (!userTenant) {
          return {
            tenantId,
            success: false,
            message: "Usuário não encontrado neste tenant",
          };
        }

        const updated = await prisma.userTenant.update({
          where: {
            id: userTenant.id,
          },
          data: {
            active: !userTenant.active,
          },
        });

        return {
          tenantId,
          success: true,
          active: updated.active,
        };
      })
    );

    return res.json({
      success: true,
      message: "Status dos usuários atualizados",
      data: {
        userId: Number(userId),
        results,
      },
    });
  } catch (error) {
    console.error("Erro ao alterar status do usuário:", error);

    if (error instanceof Error) {
      return res.status(500).json({
        error: "Erro interno",
        message: "Erro ao alterar status do usuário",
        details: error.message,
      });
    }

    return res.status(500).json({
      error: "Erro interno",
      message: "Erro desconhecido ao alterar status do usuário",
    });
  }
};

export const findUserById: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    const { userId } = req.params;

    if (!userId || isNaN(Number(userId))) {
      return res.status(400).json({
        error: "Parâmetros inválidos",
        message: "UserId deve ser um número válido",
      });
    }

    /**
     * SO QUEM DIVIDE UMA LOJA COM O ALVO.
     *
     * Esta rota nao tem `:tenantSlug`, entao o `exigirMembroDoTenant` nao
     * alcanca: a amarra tem de ser feita aqui. E ela nao e opcional, porque
     * o `verifyJWT` aceita QUALQUER token assinado com o DEFAULT_TOKEN — e o
     * cadastro publico da vitrine (`controllers/auth.ts`, `POST /signup`)
     * emite exatamente um desses, contra a mesma tabela `User`. Sem esta
     * checagem, quem se cadastrasse como cliente em qualquer loja percorria
     * /admin/user/1..N e levava nome, e-mail, telefone e a lista de lojas de
     * todo mundo da plataforma.
     *
     * O cruzamento e por LOJA EM COMUM e nao por loja da URL porque e isso
     * que a tela faz: o botao de editar nasce numa linha da lista de
     * `usersTenant`, que ja so traz gente das lojas de quem esta olhando.
     *
     * A RESPOSTA NAO MUDA DE FORMATO. Filtrar o array `tenants` para so as
     * lojas em comum seria tentador e quebraria a tela: `Users.tsx:314`
     * inicializa `editTenants` a partir dele, e o modal de edicao passaria a
     * desmarcar as lojas que nao aparecessem.
     */
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({
        error: "Não autorizado",
        message: "Token não fornecido",
      });
    }

    const lojaEmComum = await prisma.userTenant.findFirst({
      where: {
        userId: chamador.id,
        tenant: { users: { some: { userId: Number(userId) } } },
      },
      select: { id: true },
    });

    if (!lojaEmComum) {
      return res.status(403).json({
        error: "Acesso negado",
        message: "Usuário sem acesso a este cadastro",
      });
    }

    const user = await prisma.user.findUnique({
      where: {
        id: Number(userId),
      },
      select: {
        id: true,
        nome: true,
        email: true,
        telefone: true,
        tenants: {
          select: {
            id: true,
            tenantId: true,
            cargo: true,
            active: true,
            ultimo_login: true,
            tenant: {
              select: {
                id: true,
                nome: true,
                slug: true,
                img: true,
              },
            },
            roles: {
              select: {
                codigo: true,
              },
            },
            claims: {
              select: {
                codigo: true,
              },
            },
          },
        },
      },
    });

    if (!user) {
      return res.status(404).json({
        error: "Não encontrado",
        message: "Usuário não encontrado",
      });
    }

    // Formata a resposta
    const formattedUser = {
      ...user,
      tenants: user.tenants.map((tenant) => ({
        id: tenant.tenant.id,
        nome: tenant.tenant.nome,
        slug: tenant.tenant.slug,
        cargo: tenant.cargo,
        active: tenant.active,
        img: tenant.tenant.img,
        ultimo_login: tenant.ultimo_login,
        roles: tenant.roles.map((r) => r.codigo),
        claims: tenant.claims.map((c) => c.codigo),
      })),
    };

    return res.json({
      success: true,
      data: formattedUser,
    });
  } catch (error) {
    console.error("Erro ao buscar usuário:", error);

    if (error instanceof Error) {
      return res.status(500).json({
        error: "Erro interno",
        message: "Erro ao buscar usuário",
        details: error.message,
      });
    }

    return res.status(500).json({
      error: "Erro interno",
      message: "Erro desconhecido ao buscar usuário",
    });
  }
};

export const findUserTenants: RequestHandler = async (
  req: Request,
  res: Response
) => {
  try {
    // A lista sai do usuario do token resolvido pelo middleware; sem isto
    // `userId: undefined` devolvia os vinculos de todo mundo.
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({
        error: "Não autorizado",
        message: "Token não fornecido",
      });
    }

    const userTenants = await prisma.userTenant.findMany({
      where: {
        userId: chamador.id,
        active: true,
      },
      select: {
        tenant: {
          select: {
            id: true,
            nome: true,
            slug: true,
            img: true,
          },
        },
        cargo: true,
        roles: {
          select: {
            codigo: true,
          },
        },
        claims: {
          select: {
            codigo: true,
          },
        },
      },
    });

    const formattedTenants = userTenants.map((ut) => ({
      id: ut.tenant.id,
      nome: ut.tenant.nome,
      slug: ut.tenant.slug,
      img: ut.tenant.img,
      cargo: ut.cargo,
      roles: ut.roles.map((r) => r.codigo),
      claims: ut.claims.map((c) => c.codigo),
    }));

    return res.json({
      success: true,
      data: formattedTenants,
    });
  } catch (error) {
    console.error("Erro ao buscar tenants:", error);
    if (error instanceof Error) {
      return res.status(500).json({
        error: "Erro interno",
        message: "Erro ao buscar tenants",
        details: error.message,
      });
    }
    return res.status(500).json({
      error: "Erro interno",
      message: "Erro desconhecido ao buscar tenants",
    });
  }
};

export const getUsersByTenantId: RequestHandler = async (req, res) => {
  try {
    const { tenantId } = req.params;

    if (!tenantId || isNaN(Number(tenantId))) {
      return res.status(400).json({
        message: "O ID do tenant é obrigatório e deve ser um número.",
      });
    }

    // Idem: o `hasAccess` tem de ser o vinculo de QUEM CHAMA com esta loja.
    const chamador = (req as ExtendedRequest).user;
    if (!chamador) {
      return res.status(401).json({ message: "Token não fornecido." });
    }

    // Verificar se o usuário logado tem acesso ao tenant
    const hasAccess = await prisma.userTenant.findFirst({
      where: {
        userId: chamador.id,
        tenantId: Number(tenantId),
      },
    });

    if (!hasAccess) {
      return res
        .status(403)
        .json({ message: "Você não tem permissão para acessar este tenant." });
    }

    // Buscar todos os usuários associados ao tenant
    const usersInTenant = await prisma.userTenant.findMany({
      where: {
        tenantId: Number(tenantId),
      },
      select: {
        active: true,
        cargo: true,
        user: {
          select: {
            id: true,
            nome: true,
            email: true,
            telefone: true,
          },
        },
      },
    });

    // Formatar a resposta
    const formattedUsers = usersInTenant.map((ut) => ({
      id: ut.user.id,
      nome: ut.user.nome,
      email: ut.user.email,
      telefone: ut.user.telefone,
      cargo: ut.cargo,
      active: ut.active,
    }));

    return res.json({ success: true, data: formattedUsers });
  } catch (error) {
    // O ramo `jwt.JsonWebTokenError` saiu daqui junto com o `jwt.verify`
    // manual: token invalido nao chega mais ao controller, o `verifyJWT`
    // responde 401 antes.
    console.error("Erro ao buscar usuários pelo tenant:", error);
    return res
      .status(500)
      .json({ message: "Erro interno ao buscar usuários." });
  }
};
