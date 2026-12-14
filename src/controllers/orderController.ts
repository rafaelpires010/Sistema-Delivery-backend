import { Request, Response } from "express";
import { Prisma, PrismaClient } from "@prisma/client";
import jwt from "jsonwebtoken";
import { ExtendedRequest } from "../types/extended-request";
import { randomBytes } from "crypto";
import { agruparEscolhas } from "../services/pedido/agruparEscolhas";
import { validarEscolhas } from "../services/pedido/validarEscolhas";
import { explodirFicha } from "../services/estoque/explodirFicha";
import type { ItemConsumo } from "../services/estoque/types";
import { carregarFichas } from "../services/estoque/carregarFichas";
import { precoDaOpcao } from "../services/cardapio/precoDaOpcao";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
import { estornarPedido } from "../services/estoque/estornarPedido";
import { ORIGEM_BALCAO } from "../services/balcao/vendaDeBalcao";
import { notificarIfood } from "../services/ifood/notificarIfood";
import { mudancaManualPermitida } from "../services/ifood/mudancaManual";
import { mudancaDeStatusPermitida } from "../services/pedidos/statusTerminal";
import { comQuantidadeNasOpcoes } from "../services/pedido/opcoesDoPedido";

const prisma = new PrismaClient();
const GUEST_ORDER_SECRET =
  process.env.GUEST_ORDER_TOKEN_SECRET || "default_guest_secret";

const ORDER_INCLUDE = {
  products: {
    include: {
      complements: { include: { product: { include: { category: true } } } },
      product: { include: { category: true } },
    },
  },
  orderAddress: true,
  user: true,
  order_user: {
    select: { id: true, nome: true, email: true, telefone: true },
  },
  formaPagamento: true,
  cupom: true,
  statuses: true,
} satisfies Prisma.OrderInclude;

/**
 * O que o CORPO da requisicao pode dizer sobre um produto do carrinho: o id,
 * e as opcoes escolhidas. Mais nada.
 *
 * `nome` e `preco` SAIRAM DAQUI de proposito. O checkout comecava o preco do
 * item em `item.product.preco` e gravava `nome_produto`/`preco_produto` com
 * o que o navegador mandou: quem editasse o corpo pagava o que quisesse.
 * Os dois agora vem da linha de `Product` que o controller ja lia do banco, e
 * sem os campos aqui nao ha como voltar a usa-los por engano.
 *
 * `selectedComplements` e `unknown` porque os dois formatos em circulacao
 * (id repetido da loja antiga e `{ id, quantidade }`) so convergem dentro de
 * `agruparEscolhas`. Tipar aqui seria descrever um dos dois e mentir sobre o
 * outro — e convidaria alguem a ler o payload cru de novo.
 */
interface CartProduct {
  id: number;
  selectedComplements?: unknown;
}

interface CartItem {
  product: CartProduct;
  qt: number;
}

interface OrderProduct {
  id_produto: number;
  nome_produto: string;
  preco_produto: number;
  quantidade: number;
  complementIds?: number[];
}

export const getAllOrders = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    /**
     * A ESTEIRA E DE DELIVERY: venda de balcao fica de fora.
     *
     * Ela nasce concluida — o cliente ja pagou e ja levou. Na esteira ficaria
     * parada numa coluna para sempre, e no contador de "pedidos aguardando
     * aceite" (que sai desta mesma lista) piscaria pedindo uma acao que nao
     * existe. Quem precisa ver venda de balcao e a tela de Balcao; quem
     * precisa do faturamento inteiro — caixa, relatorios — le `Order`
     * direto e continua enxergando as duas origens.
     */
    const orders = await prisma.order.findMany({
      where: { id_tenant: tenant.id, origem: { not: ORIGEM_BALCAO } },
      include: {
        user: {
          select: {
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
        orderAddress: {
          select: {
            rua: true,
            numero: true,
            cep: true,
            cidade: true,
            estado: true,
            bairro: true,
            complemento: true,
          },
        },
        formaPagamento: {
          select: {
            id: true,
            nome: true,
            tipo: true,
          },
        },
        products: {
          include: {
            complements: {
              include: {
                product: {
                  include: {
                    category: true,
                  },
                },
              },
            },
            product: {
              include: {
                category: true,
              },
            },
          },
        },
        statuses: true,
        cupom: true,
      },
    });

    // As opcoes saem da tabela com quantidade, nao da juncao legada.
    const comOpcoes = await comQuantidadeNasOpcoes(orders);

    // Transforma os dados para sempre ter o campo user preenchido
    const transformedOrders = comOpcoes.map((order) => {
      const { order_user, ...rest } = order;
      return {
        ...rest,
        user: order.user || order_user,
      };
    });

    res.status(200).json(transformedOrders);
  } catch (error) {
    console.error("Erro ao buscar pedidos:", error);
    res.status(500).json({ error: "Erro ao buscar pedidos", details: error });
  }
};

export const getOrderById = async (req: Request, res: Response) => {
  const { id, tenantSlug } = req.params;

  try {
    /**
     * O pedido DESTA loja, e nao o pedido de id tal.
     *
     * A busca era `where: { id }` — e o id do pedido e global. Qualquer
     * lojista logado lia o pedido de qualquer outra loja: nome, telefone,
     * endereco completo do cliente, itens e valor. O id do pedido e um
     * inteiro sequencial, entao nem era preciso adivinhar.
     */
    const order = await prisma.order.findFirst({
      where: { id: Number(id), tenant: { slug: tenantSlug } },
      include: {
        cupom: true,
        formaPagamento: true,
        products: {
          include: {
            complements: {
              include: {
                product: {
                  include: {
                    category: true,
                  },
                },
              },
            },
            product: {
              include: {
                category: true,
              },
            },
          },
        },
        statuses: true,
        orderAddress: true,
        user: true,
      },
    });

    if (!order) {
      return res.status(404).json({ error: "Pedido não encontrado." });
    }

    const [comOpcoes] = await comQuantidadeNasOpcoes([order]);
    res.status(200).json(comOpcoes);
  } catch (error) {
    console.error("Erro ao buscar pedido:", error);
    res.status(500).json({ error: "Erro ao buscar pedido", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

export const getAllOrdersByUserAndTenant = async (
  req: Request,
  res: Response
) => {
  const { tenantSlug } = req.params;

  /**
   * "MEUS PEDIDOS" — E O PIOR DOS DOZE, porque nao precisava de ataque.
   *
   * O filtro saia de `decoded.id`, reparseado do header. O token do cadastro
   * publico da vitrine nao carrega `id`, e o Prisma 5 sem
   * `strictUndefinedChecks` DESCARTA `where: { id_user: undefined }`: o
   * cliente que acabava de se cadastrar na loja abria "meus pedidos" e
   * recebia os pedidos de todos os outros clientes, com `user` incluido na
   * resposta — nome, e-mail e telefone.
   *
   * Agora o `id` vem do usuario que o `verifyJWT` carregou do banco.
   */
  const chamador = (req as ExtendedRequest).user;

  if (!chamador) {
    return res
      .status(401)
      .json({ error: "Token de autenticação não fornecido." });
  }

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    const orders = await prisma.order.findMany({
      where: {
        id_user: chamador.id,
        id_tenant: tenant.id,
      },
      include: {
        cupom: true,
        formaPagamento: true,
        products: {
          include: {
            complements: {
              include: {
                product: {
                  include: {
                    category: true,
                  },
                },
              },
            },
            product: {
              include: {
                category: true,
              },
            },
          },
        },
        statuses: true,
        orderAddress: true,
        user: true,
      },
    });
    res.status(200).json(await comQuantidadeNasOpcoes(orders));
  } catch (error) {
    console.error("Erro ao buscar pedidos:", error);

    if (error === "JsonWebTokenError") {
      return res.status(401).json({ error: "Token inválido." });
    }

    res.status(500).json({ error: "Erro ao buscar pedidos", details: error });
  } finally {
    await prisma.$disconnect();
  }
};

export const createOrder = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const {
    address,
    paymentMethodId,
    changeFor,
    cupom, // cupom object or code
    cart,
    shippingValue,
    observacao,
    tempo_estimado,
    guestInfo,
    is_retirada,
  } = req.body as {
    address?: any; // address can have name/phone for guests
    paymentMethodId: number;
    changeFor: number;
    cupom: any;
    cart: CartItem[];
    shippingValue: number;
    observacao?: string;
    tempo_estimado: number;
    guestInfo?: { nome: string; email: string; telefone: string };
    is_retirada?: boolean;
  };

  const token = req.headers.authorization?.split(" ")[1];

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });
    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Quantidade de carrinho deve ser positiva: `qt` alimenta o consumo de
    // estoque sem sinal próprio — um `qt` negativo ou zero vindo
    // do corpo do request viraria uma ENTRADA de estoque a partir de uma
    // venda quando invertido para movimento. Validado antes de qualquer
    // escrita.
    if (
      !Array.isArray(cart) ||
      cart.length === 0 ||
      cart.some((item) => !Number.isFinite(item?.qt) || item.qt <= 0)
    ) {
      return res.status(400).json({
        error: "O carrinho deve conter itens com quantidade maior que zero.",
      });
    }

    /**
     * QUEM E O CLIENTE — E O UNICO DOS DOZE PONTOS CUJA ROTA PODE NAO TER
     * `verifyJWT`.
     *
     * Este controller e montado duas vezes: em `POST /admin/:tenantSlug/order`
     * (painel, atras de `verifyJWT` + `exigirMembroDoTenant`) e em
     * `POST /:tenantSlug/orders` (routes/orderRouter.ts), o checkout da
     * vitrine, ABERTO DE PROPOSITO porque o cliente fecha pedido sem conta.
     * Na rota aberta nao ha middleware e `req.user` nao existe.
     *
     * Por isso aqui ha dois caminhos, e nenhum deles usa `decoded.id`:
     * quando o middleware rodou, vale o usuario que ele ja carregou do banco;
     * quando nao rodou, o token e resolvido PELO E-MAIL, do mesmo jeito que o
     * `verifyJWT` resolve. O `id` do payload nunca entra na consulta — com o
     * token do cadastro antigo ele vem `undefined`, e `findUnique({ where:
     * { id: undefined } })` estoura erro de argumento: o cliente recem-
     * cadastrado caia no `catch`, virava convidado e levava 400 por nao ter
     * mandado `guestInfo`. Nao fechava pedido nenhum.
     */
    let user: { id: number; nome: string; telefone: string } | null = null;
    const autenticado = (req as ExtendedRequest).user;
    if (autenticado) {
      user = autenticado;
    } else if (token) {
      try {
        const decoded = jwt.verify(
          token,
          process.env.DEFAULT_TOKEN as string
        ) as { email?: string };
        const userExists = decoded.email
          ? await prisma.user.findUnique({ where: { email: decoded.email } })
          : null;
        if (userExists) {
          user = userExists;
        }
      } catch (error) {
        console.log("Token inválido, continuando como convidado.");
      }
    }

    if (
      !user &&
      (!guestInfo?.nome || !guestInfo?.email || !guestInfo?.telefone)
    ) {
      return res.status(400).json({
        error:
          "Nome, email e telefone são obrigatórios para pedidos de convidado.",
      });
    }

    if (!is_retirada && !address) {
      return res
        .status(400)
        .json({ error: "Endereço é obrigatório para pedidos de entrega." });
    }

    const formaPagamento = await prisma.formasPagamento.findFirst({
      where: { id: paymentMethodId, tenantId: tenant.id, ativo: true },
    });
    if (!formaPagamento) {
      return res
        .status(400)
        .json({ error: "Forma de pagamento inválida ou inativa." });
    }

    let calculatedSubtotal = 0;
    /**
     * Uma entrada por linha do pedido, ja resolvida contra o banco. Cada uma
     * carrega as opcoes com QUANTAS unidades e por QUANTO cada unidade saiu —
     * os dois numeros que a tabela nova grava e que a junção antiga nao tem
     * onde guardar.
     */
    const linhasDoPedido: {
      id_produto: number;
      nome_produto: string;
      preco_produto: number;
      quantidade: number;
      opcoes: {
        id_complement: number;
        quantidade: number;
        preco_unitario: number;
      }[];
    }[] = [];
    /**
     * O consumo de estoque é montado AQUI, a partir do que já foi resolvido,
     * e não por `consumoDoCarrinho(cart)` sobre o payload cru. Duas razões:
     * o formato novo `{ id, quantidade }` não traz o `product` da opção que
     * aquela função lê (um pedido com ele estourava TypeError e virava 500),
     * e ela contava `item.qt` por opção — 2x bacon numa pizza dava baixa de
     * UMA porção, o mesmo "2 virou 1" que esta feature existe para fechar.
     */
    const itensConsumo: ItemConsumo[] = [];

    for (const item of cart) {
      const product = await prisma.product.findUnique({
        where: { id: item.product.id, id_tenant: tenant.id },
      });

      if (!product) {
        return res
          .status(404)
          .json({ error: `Produto com ID ${item.product.id} não encontrado.` });
      }

      // Entrada unica dos dois formatos (id repetido da loja antiga e
      // {id, quantidade}): daqui para baixo so existe o formato agrupado.
      const { escolhas: selectedComplements, invalidas } = agruparEscolhas(
        item.product.selectedComplements ?? [],
      );
      if (invalidas > 0) {
        return res.status(400).json({
          error: "Um ou mais complementos selecionados são inválidos.",
          details: { complementosInvalidos: invalidas },
        });
      }

      /**
       * AS REGRAS DO LOJISTA VALEM AQUI, ANTES DE QUALQUER ESCRITA.
       *
       * `min_escolha`, `max_escolha` e `max_por_opcao` existiam so na tela do
       * painel: um grupo "escolha 2, ate 2 da mesma" deixou o cliente levar 4
       * unidades. `validarEscolhas` e pura e ja sabia dizer isso desde a Task
       * 4; faltava alguem chama-la.
       *
       * RODA SEMPRE, inclusive com a lista vazia — e assim que `min_escolha`
       * passa a existir no servidor. Validar so quando o cliente escolheu
       * alguma coisa deixaria o grupo obrigatorio ser pulado simplesmente nao
       * mandando nada, que e a forma mais facil de burlar.
       *
       * Os grupos vem do PRODUTO e do TENANT: um id de opcao de outro produto
       * — ou de outra loja — nao esta em grupo nenhum daqui e vira violacao.
       * Grupo inativo fica de fora: ele nao cobra minimo nem oferece opcao.
       */
      const grupos = await prisma.complements.findMany({
        where: {
          id_tenant: tenant.id,
          ativo: true,
          products: { some: { id: product.id } },
        },
        select: {
          id: true,
          nome: true,
          titulo: true,
          min_escolha: true,
          max_escolha: true,
          max_por_opcao: true,
          items: { select: { id: true, ativo: true } },
        },
      });

      const violacoes = validarEscolhas(grupos, selectedComplements);
      if (violacoes.length > 0) {
        return res.status(400).json({
          // A mensagem nomeia o grupo como o cliente o le no cardapio; sem
          // isso ele leria "complemento 37" e nao saberia o que corrigir.
          error: violacoes[0].mensagem,
          details: { violacoes },
        });
      }

      /**
       * O PRECO DO ITEM E DO BANCO — AGORA O DO PRODUTO TAMBEM.
       *
       * Comeca em `product.preco`, a linha que este mesmo laco acabou de ler
       * do banco, e nao em `item.product.preco`, que era um numero do corpo
       * da requisicao.
       *
       * A VERSAO ANTERIOR DESTE COMENTARIO ESCONDIA O FURO: ela afirmava que
       * esta conta era "a AUTORIDADE" e que "o total do carrinho nunca e
       * aceito como veio". Era verdade so das OPCOES — a base do item vinha
       * do navegador, e quem lesse o comentario parava de procurar
       * exatamente onde estava o problema.
       *
       * ENTAO O ESCOPO AQUI E O ITEM, E SO ELE. O que ainda vem do corpo sem
       * o servidor conferir: `shippingValue`, que entra inteiro em
       * `finalPrice` e em `Order.shippingPrice`, e `changeFor`, que vira
       * `Order.troco`. Repetir "a conta inteira" seria cometer de novo o
       * exagero que este comentario veio consertar.
       */
      let itemPrice = product.preco;
      const opcoesDaLinha: {
        id_complement: number;
        quantidade: number;
        preco_unitario: number;
      }[] = [];

      if (selectedComplements.length > 0) {
        // Buscar os complementos
        const complements = await prisma.complement.findMany({
          where: {
            id: {
              in: selectedComplements.map((sc) => sc.id),
            },
          },
          include: {
            product: true,
          },
        });

        if (complements.length !== selectedComplements.length) {
          return res.status(400).json({
            error: "Um ou mais complementos selecionados são inválidos.",
            details: {
              complementosEncontrados: complements.length,
              complementosSolicitados: selectedComplements.length,
            },
          });
        }

        const porId = new Map(complements.map((c) => [c.id, c]));

        /**
         * O preco de uma opcao vem da LIGACAO, nao do produto.
         *
         * Antes isto somava `complement.product.preco` direto, e com isso um
         * refrigerante incluso num combo era cobrado de novo aqui mesmo que
         * a loja o tivesse zerado — o servidor cobraria o que a vitrine nao
         * mostrou. `precoDaOpcao` resolve a heranca num lugar so, e o `??`
         * dele preserva o ZERO deliberado.
         *
         * VEZES A QUANTIDADE. `somaDasOpcoes` contava cada opcao UMA vez;
         * depois que a Task 7 passou a agrupar os ids repetidos, "2x
         * Cremosinho" chegava aqui como uma entrada so e era cobrado como 1x
         * — calado, que e pior que o 400 de antes.
         */
        for (const sc of selectedComplements) {
          const complement = porId.get(sc.id)!;
          const precoUnitario = precoDaOpcao(complement);
          itemPrice += precoUnitario * sc.quantidade;
          opcoesDaLinha.push({
            id_complement: complement.id,
            quantidade: sc.quantidade,
            preco_unitario: precoUnitario,
          });
          // 2 pizzas com 2 bacons cada consomem 4 porcoes de bacon.
          itensConsumo.push({
            productId: complement.productId,
            quantidade: item.qt * sc.quantidade,
          });
        }
      }

      calculatedSubtotal += itemPrice * item.qt;
      itensConsumo.push({ productId: product.id, quantidade: item.qt });

      linhasDoPedido.push({
        id_produto: product.id,
        // Do banco tambem: `nome_produto` e `preco_produto` sao o documento
        // do que foi vendido, e vinham do corpo da requisicao.
        nome_produto: product.nome,
        preco_produto: product.preco,
        quantidade: item.qt,
        opcoes: opcoesDaLinha,
      });
    }

    let discount = 0;
    let cupomToUpdate: { id: number } | null = null;

    if (cupom && cupom.codigo) {
      const dbCupom = await prisma.cupons.findFirst({
        where: { codigo: cupom.codigo, tenantId: tenant.id, ativo: true },
      });

      if (!dbCupom) return res.status(400).json({ error: "Cupom inválido." });
      if (dbCupom.validade && dbCupom.validade < new Date())
        return res.status(400).json({ error: "Cupom expirado." });
      if (dbCupom.limiteUso && dbCupom.usosAtuais >= dbCupom.limiteUso)
        return res.status(400).json({ error: "Cupom esgotado." });
      if (dbCupom.valorMinimo && calculatedSubtotal < dbCupom.valorMinimo) {
        return res.status(400).json({
          error: `Pedido mínimo para este cupom é de R$ ${dbCupom.valorMinimo.toFixed(
            2
          )}`,
        });
      }

      if (dbCupom.tipoDesconto === "percentual") {
        discount = calculatedSubtotal * (dbCupom.desconto / 100);
      } else {
        discount = dbCupom.desconto;
      }
      cupomToUpdate = { id: dbCupom.id };
    }

    let finalPrice = calculatedSubtotal + shippingValue - discount;

    const orderCreateData: any = {
      id_tenant: tenant.id,
      id_user: user?.id,
      formaPagamentoId: paymentMethodId,
      troco: changeFor,
      shippingPrice: shippingValue,
      subtotal: calculatedSubtotal,
      preco: finalPrice,
      status: "received",
      origem: "DELIVERY",
      observacao,
      cupomId: cupomToUpdate?.id,
      tempo_estimado: tempo_estimado,
      is_retirada: is_retirada ?? false,
      // As linhas do pedido NAO entram aninhadas aqui: cada uma e criada
      // dentro da transacao para que o seu `id` volte, e e com esse id que a
      // opcao e gravada na tabela nova.
      statuses: {
        create: {
          status: "received",
          created_at: new Date(),
        },
      },
    };

    if (!is_retirada && address) {
      orderCreateData.orderAddress = {
        create: {
          rua: address.rua,
          numero: address.numero,
          cep: address.cep,
          bairro: address.bairro,
          cidade: address.cidade,
          estado: address.estado,
          complemento: address.complemento,
        },
      };
    }

    if (!user && guestInfo) {
      orderCreateData.order_user = {
        create: {
          nome: guestInfo.nome,
          email: guestInfo.email,
          telefone: guestInfo.telefone,
        },
      };
    }

    // O guestToken é randomBytes(8) e não depende do retorno do create —
    // gerado aqui e incluído no próprio create, evitando um segundo write
    // (order.update) só para gravá-lo.
    const ehConvidado = !user;
    const guestToken = ehConvidado ? randomBytes(8).toString("hex") : undefined;
    const guestTokenExpiry = ehConvidado
      ? new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 horas
      : undefined;

    if (ehConvidado) {
      orderCreateData.guestToken = guestToken;
      orderCreateData.guestTokenExpiry = guestTokenExpiry;
    }

    // LEITURAS — fora da transação. `carregarFichas` faz I/O de rede que
    // não precisa de atomicidade; segurar a transação aberta durante essa
    // leitura é o que faz uma transação interativa do Prisma estourar
    // timeout sob carga concorrente.
    const fichas = await carregarFichas(
      tenant.id,
      itensConsumo.map((i) => i.productId)
    );
    const consumo = explodirFicha(itensConsumo, fichas);

    // ESCRITAS — tudo ou nada. Timeout explícito de 15s: com a trava de
    // linha (SELECT ... FOR UPDATE) que aplicarMovimentos usa por insumo,
    // pedidos concorrentes que tocam o mesmo insumo enfileiram
    // e podem facilmente ultrapassar o padrão do Prisma para transação
    // interativa (5s), abortando com P2028.
    const criadoNaTransacao = await prisma.$transaction(
      async (tx) => {
        const criado = await tx.order.create({
          data: orderCreateData as Prisma.OrderCreateInput,
          select: { id: true },
        });

        /**
         * DUAL-WRITE: a opcao vai para as DUAS tabelas, na mesma transacao da
         * linha do pedido.
         *
         * `Order_Product_Complement` e a ligacao de verdade — quantidade e
         * preco congelado. `Order_Product.complements` (a junção implicita
         * `_ComplementToOrder_Product`) tem unico em (A,B): A LINHA LEGADA E
         * UMA SOMBRA SEM QUANTIDADE, UM PAR POR OPCAO. "2x Cremosinho"
         * fisicamente nao cabe nela, entao leitor legado conta a menos e
         * re-precifica durante a janela de migracao — ISSO E ESPERADO, NAO E
         * BUG (desenho §7.2: degrada para 1 unidade, menos pior que erro).
         *
         * Nao "consertar" apagando a escrita legada: todo leitor ainda nao
         * migrado (getOrderById, fechamento do balcao e, pior, a COMANDA DA
         * COZINHA em services/impressao/pedidoParaNota.ts) mostraria o pedido
         * SEM OPCAO NENHUMA, em silencio — e a cozinha montaria o lanche
         * errado no unico lugar onde ninguem olha uma tela. Os leitores
         * migram na Task 11; ate la e o dual-write que os mantem corretos.
         *
         * A tabela nova vai por SQL cru: o Prisma Client gerado nesta maquina
         * ainda nao a conhece (`prisma generate` falha com EPERM aqui).
         */
        for (const linha of linhasDoPedido) {
          const orderProduct = await tx.order_Product.create({
            data: {
              order: { connect: { id: criado.id } },
              product: { connect: { id: linha.id_produto } },
              nome_produto: linha.nome_produto,
              preco_produto: linha.preco_produto,
              quantidade: linha.quantidade,
              // A sombra legada: um par por opcao distinta, sem quantidade.
              complements: {
                connect: linha.opcoes.map((o) => ({ id: o.id_complement })),
              },
            },
            select: { id: true },
          });

          for (const opcao of linha.opcoes) {
            // `quantidade` e a da OPCAO, nao a do produto, e e POR UNIDADE
            // DO PRODUTO — nao o total da linha (2 pizzas x 2 bacons grava 2
            // e 2, que sao quatro bacons). Os dois campos tem o mesmo nome e
            // o mesmo tipo, a um nivel de distancia. E o
            // `@default(1)` do schema torna a coluna opcional no create, o que
            // faz um escritor distraido gravar 1 em silencio — que e o bug que
            // esta feature existe para consertar.
            await tx.$executeRawUnsafe(
              `INSERT INTO "Order_Product_Complement" ("id_order_product", "id_complement", "quantidade", "preco_unitario") VALUES ($1, $2, $3, $4)`,
              orderProduct.id,
              opcao.id_complement,
              opcao.quantidade,
              opcao.preco_unitario
            );
          }
        }

        if (cupomToUpdate) {
          await tx.cupons.update({
            where: { id: cupomToUpdate.id },
            data: { usosAtuais: { increment: 1 } },
          });
        }

        if (consumo.size > 0) {
          await aplicarMovimentos(
            tx,
            [...consumo].map(([insumoId, quantidade]) => ({
              insumoId,
              quantidade: quantidade.negated(), // venda é SAÍDA
              tipo: "SAIDA_VENDA" as const,
            })),
            { tenantId: tenant.id, orderId: criado.id }
          );
        }

        // Relido aqui, ja com tudo gravado, porque o `create` acima nao
        // devolve mais as linhas do pedido (elas nascem depois dele).
        return tx.order.findUniqueOrThrow({
          where: { id: criado.id },
          include: ORDER_INCLUDE,
        });
      },
      { timeout: 15000 }
    );

    // As opcoes saem da tabela nova, com quantidade. Depois do commit: dentro
    // da transacao o cliente global nao enxerga o que ela acabou de gravar.
    //
    // NUNCA LANCA. O pedido e o estoque ja foram gravados: um erro aqui viraria
    // 500 para o cliente, que tentaria de novo e criaria um pedido duplicado
    // com segunda baixa de estoque. Se a leitura falhar, responde com o dado
    // legado que ja esta em maos (as opcoes, sem a quantidade).
    let order: typeof criadoNaTransacao = criadoNaTransacao;
    try {
      [order] = await comQuantidadeNasOpcoes([criadoNaTransacao]);
    } catch (erroDeLeitura) {
      console.error(
        `Pedido ${criadoNaTransacao.id} gravado; falha ao ler as opcoes com quantidade para a resposta:`,
        erroDeLeitura
      );
    }

    // Socket depois do commit: emitir dentro da transação faria um
    // rollback deixar um pedido fantasma na tela da cozinha — o impresso
    // sairia, mas o pedido nunca teria existido no banco.
    // NADA que rode depois do commit pode virar erro para o cliente: o pedido
    // e o estoque ja foram gravados, e um 500 aqui faria o cliente repetir e
    // duplicar. Mesmo padrao do `order_updated` em `updateOrderStatus`. Um
    // adapter de socket fora do ar (`fetchSockets` rejeita) e o caso classico.
    try {
      const io = req.app.get("socketio");
      if (io) {
        const roomName = `tenant-${tenant.id}`;
        // Padroniza o campo user para sempre trazer os dados do cliente
        const { order_user, ...orderToSend } = {
          ...order,
          user: order.user || order.order_user || null,
        };
        console.log("📡 Emitindo evento new_order para sala:", roomName);
        // EMITE PRIMEIRO. O `new_order` e o comportamento do produto: e ele
        // que acende a tela da cozinha. O log e o contador de sockets abaixo
        // sao diagnostico, e diagnostico nunca pode impedir o essencial —
        // se `fetchSockets` rejeitasse antes do emit, o cliente receberia 201
        // e ninguem prepararia o pedido.
        io.to(roomName).emit("new_order", orderToSend);
        console.log("✅ Evento new_order emitido com sucesso");

        try {
          console.log(
            "📦 Dados do pedido (enviados no websocket):",
            JSON.stringify(orderToSend, null, 2)
          );
          const socketsInRoom = await io.in(roomName).fetchSockets();
          console.log(
            `👥 Número de sockets na sala ${roomName}:`,
            socketsInRoom.length
          );
        } catch (erroDeDiagnostico) {
          console.error(
            "Falha no diagnostico do socket (o evento ja saiu):",
            erroDeDiagnostico
          );
        }
      } else {
        console.log("❌ Socket.IO não configurado, pulando emissão de evento.");
      }
    } catch (erroDoSocket) {
      console.error(
        `Pedido ${criadoNaTransacao.id} gravado; falha ao emitir new_order:`,
        erroDoSocket
      );
    }

    if (!user) {
      return res.status(201).json({ ...order, guestToken: order.guestToken });
    }

    return res.status(201).json(order);
  } catch (error) {
    console.error("Erro ao criar pedido:", error);
    return res
      .status(500)
      .json({ error: "Erro ao criar pedido", details: error });
  }
};

export const updateOrderStatus = async (req: Request, res: Response) => {
  const { tenantSlug, orderId } = req.params; // ID do tenant e do pedido a ser atualizado
  const { status, cancellationCode, cancellationDescription } = req.body; // Novo status fornecido na requisição

  console.log("Dados recebidos para atualização do status do pedido:", {
    tenantSlug,
    orderId,
    status,
  });

  try {
    // Verificar se o tenant existe
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      console.log("Tenant não encontrado:", tenantSlug);
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    console.log("Tenant encontrado:", tenant);

    // Verificar se o pedido existe
    const orderExists = await prisma.order.findUnique({
      where: { id: Number(orderId), id_tenant: tenant.id },
    });

    if (!orderExists) {
      console.log("Pedido não encontrado:", orderId);
      return res.status(404).json({ error: "Pedido não encontrado." });
    }

    console.log("Pedido encontrado:", orderExists);

    // A API do iFood nao oferece conclusao para pedido entregue pela loja;
    // quem conclui e o iFood, e o CONCLUDED chega pelo polling. Permitir que
    // o operador finalize aqui deixaria o nosso painel dizendo 'entregue'
    // enquanto o Gestor de Pedidos mostra 'em rota', sem como reconciliar.
    if (!mudancaManualPermitida(orderExists.origem, status)) {
      return res.status(409).json({
        error:
          "Pedido do iFood e finalizado pelo proprio iFood. O status sera " +
          "atualizado sozinho assim que eles concluirem a entrega.",
      });
    }

    // Pedido cancelado nao volta. A defesa precisa morar AQUI, e nao na
    // tela: o painel aberto em duas abas tem duas copias do mesmo pedido, e
    // a aba que nao cancelou continua oferecendo "Iniciar Preparo" sobre uma
    // copia velha. Esconder o botao ajuda; so o servidor decide.
    const veredicto = mudancaDeStatusPermitida(orderExists.status, status);
    if (!veredicto.ok) {
      return res.status(409).json({ error: veredicto.motivo });
    }

    const dataToUpdate: any = {
      status,
      statuses: {
        create: {
          status,
          created_at: new Date(),
        },
      },
    };

    if (status === "delivered") {
      dataToUpdate.dataHora_entrega = new Date();
    }

    // A guarda evita o erro de constraint no caso comum do painel
    // reenviar o mesmo status "cancelled". A defesa real contra a
    // corrida (dois cancelamentos concorrentes) é o índice único parcial
    // stock_movement_pedido_unico em StockMovement (orderId, insumoId,
    // tipo, loteId; NULLS NOT DISTINCT; WHERE orderId IS NOT NULL — ver
    // migration 20260827130000_estoque_movimento_pedido_unico_null_seguro).
    // Precisa ser NULLS NOT DISTINCT e não um @@unique comum do Prisma:
    // no Postgres, duas linhas com loteId NULL não colidem num índice
    // comum, e uma SAIDA_VENDA pré-lote tem loteId NULL — sem o índice
    // parcial, um segundo estorno dessa linha passaria batido e creditaria
    // o estoque duas vezes, em silêncio.
    const cancelando =
      status === "cancelled" && orderExists.status !== "cancelled";

    // Estoque e status do pedido, tudo ou nada. Timeout explícito de
    // 15s: a trava de linha (SELECT ... FOR UPDATE) que aplicarMovimentos
    // usa por insumo pode enfileirar cancelamentos concorrentes
    // no mesmo insumo além do padrão do Prisma para transação interativa
    // (5s), abortando com P2028.
    const updatedOrder = await prisma.$transaction(
      async (tx) => {
        const atualizado = await tx.order.update({
          // `id_tenant` no `where`, e nao so o id: a trava da escrita nao
          // pode depender de a checagem acima ter sido feita.
          where: { id: Number(orderId), id_tenant: tenant.id },
          data: dataToUpdate,
        });

        if (cancelando) {
          await estornarPedido(tx, Number(orderId), tenant.id);
        }

        return atualizado;
      },
      { timeout: 15000 }
    );

    console.log("Status do pedido atualizado com sucesso:", updatedOrder);

    /**
     * Avisa TODAS as telas abertas desta loja.
     *
     * O painel ja escutava `order_updated` — e para de tocar o alarme assim
     * que o pedido sai de `received`, e troca a copia que tem em memoria.
     * O que faltava era alguem emitir: so `new_order` era enviado, nunca
     * este. Entao, com duas abas abertas, aceitar o pedido numa deixava a
     * outra tocando indefinidamente sobre uma copia congelada no momento em
     * que ela carregou.
     *
     * Depois do commit, pelo mesmo motivo do `new_order`: so se anuncia o
     * que ja e verdade no banco. Um rollback depois do aviso deixaria as
     * outras abas mostrando um status que nunca existiu.
     *
     * O payload e o pedido INTEIRO, com os mesmos includes da listagem,
     * porque o ouvinte substitui o objeto antigo por este. Mandar so
     * `{ id, status }` apagaria itens, cliente e endereco do card.
     */
    const io = req.app.get("socketio");
    if (io) {
      try {
        const completo = await prisma.order.findUnique({
          where: { id: Number(orderId) },
          include: ORDER_INCLUDE,
        });

        if (completo) {
          // As opcoes com quantidade sao enfeite do payload; se a leitura
          // falhar, o aviso sai com o dado legado — a copia velha na tela do
          // painel seria pior.
          let comOpcoes: typeof completo = completo;
          try {
            [comOpcoes] = await comQuantidadeNasOpcoes([completo]);
          } catch (erroDeLeitura) {
            console.error("Falha ao ler as opcoes do order_updated:", erroDeLeitura);
          }
          const { order_user, ...resto } = comOpcoes;
          io.to(`tenant-${tenant.id}`).emit("order_updated", {
            ...resto,
            user: completo.user || order_user || null,
          });
        }
      } catch (erroDoSocket) {
        // A mudanca de status JA ACONTECEU. Falhar aqui pode deixar outra
        // aba desatualizada por um tempo, o que e ruim; devolver erro ao
        // operador por causa disso seria pior, porque ele tentaria de novo
        // uma acao que ja deu certo.
        console.error("Falha ao emitir order_updated:", erroDoSocket);
      }
    }

    // Depois do commit, pelo mesmo motivo do socket: so da para avisar o
    // iFood de algo que ja e verdade no nosso banco. Pedido de outra origem
    // sai sem fazer nada.
    // ATENCAO: notificarIfood PODE lancar (o `findUnique` dele fica fora do
    // `try` de la, e o banco pode falhar logo depois do commit do status).
    // Por isso a chamada e protegida AQUI: a mudanca ja aconteceu, e um 500
    // faria o operador achar que falhou e repetir a acao. Falha de rede com
    // o iFood tambem nao desfaz o que o operador acabou de fazer.
    // O motivo vem do corpo porque so o operador sabe por que esta
    // cancelando, e o iFood penaliza a loja por motivo errado. Quando
    // nao vem, notificarIfood recusa o envio e registra - o cancelamento
    // local acontece de qualquer forma.
    const cancelamento = cancellationCode
      ? { codigo: String(cancellationCode), descricao: cancellationDescription ? String(cancellationDescription) : undefined }
      : undefined;
    try {
      await notificarIfood(prisma, Number(orderId), cancelamento);
    } catch (erroDoIfood) {
      console.error(
        `Pedido ${orderId}: status atualizado, mas a notificacao ao iFood falhou:`,
        erroDoIfood
      );
    }

    res.status(200).json(updatedOrder);
  } catch (error) {
    console.error("Erro ao atualizar o status do pedido:", error);

    // O estorno e idempotente POR CONSTRAINT (stock_movement_pedido_unico),
    // nao por checagem previa. Recusar o segundo estorno e o comportamento
    // certo — credita-lo de novo inflaria o estoque em silencio, com as
    // tres invariantes ainda fechando. Mas a transacao inteira aborta
    // junto, entao a mudanca de status some tambem; sem esta traducao o
    // operador via so "Erro ao atualizar o status" e o pedido ficava
    // impossivel de cancelar pelo painel, sem explicacao nenhuma.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return res.status(409).json({
        error:
          "Este pedido já teve o estoque estornado. O status não foi " +
          "alterado de novo para não creditar o estoque em duplicidade.",
      });
    }

    res
      .status(500)
      .json({ error: "Erro ao atualizar o status do pedido", details: error });
  }
};

export const getGuestOrderByToken = async (req: Request, res: Response) => {
  const token = req.query.token as string;

  if (!token) {
    return res.status(400).json({ error: "Token não fornecido." });
  }

  try {
    const order = await prisma.order.findUnique({
      where: { guestToken: token },
      include: {
        cupom: true,
        formaPagamento: true,
        products: {
          include: {
            complements: {
              include: {
                product: {
                  include: {
                    category: true,
                  },
                },
              },
            },
            product: {
              include: {
                category: true,
              },
            },
          },
        },
        statuses: true,
        orderAddress: true,
        order_user: true,
        tenant: {
          select: {
            nome: true,
            img: true,
            slug: true,
            main_color: true,
            tenantInfo: {
              select: {
                telefone: true,
                whatsapp: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      return res.status(404).json({ error: "Pedido não encontrado." });
    }

    if (
      !order.guestTokenExpiry ||
      new Date() > new Date(order.guestTokenExpiry)
    ) {
      return res.status(410).json({ error: "O link de acesso expirou." });
    }

    if (order.id_user) {
      return res
        .status(403)
        .json({ error: "Este pedido pertence a um usuário registrado." });
    }

    const [comOpcoes] = await comQuantidadeNasOpcoes([order]);
    res.status(200).json(comOpcoes);
  } catch (error) {
    console.error("Erro ao buscar pedido de convidado:", error);
    res.status(500).json({ error: "Erro ao buscar pedido", details: error });
  }
};
