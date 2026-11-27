import { Response } from "express";
import { prisma } from "../lib/prisma";
import { ExtendedRequest } from "../types/extended-request";
import { sincronizarCatalogo } from "../services/ifood/sincronizarCatalogo";
import {
  criarTransporteCatalogo,
  descobrirCatalogoDefault,
} from "../services/ifood/transporteCatalogoIfood";
import { ifoodConfigurado } from "../services/ifood/api";
import { motivosDeCancelamento } from "../services/ifood/motivosDeCancelamento";
import {
  ErroDoIfood,
  listarMerchants,
  obterMerchant,
  obterSituacao,
  type MerchantDetalhe,
  type SituacaoOperacao,
} from "../services/ifood/merchants";

/**
 * Empurra o cardápio do tenant para a loja dele no iFood.
 *
 * Disparo manual de propósito, por ora: sincronizar a cada alteração de produto
 * significaria uma chamada ao iFood a cada tecla salva no painel, e o lojista
 * costuma editar vários itens em sequência. Um botão deixa ele decidir quando o
 * cardápio está pronto para ir ao ar.
 */
export const sincronizarCardapioIfood = async (
  req: ExtendedRequest,
  res: Response
) => {
  const { tenantSlug } = req.params;

  if (!ifoodConfigurado()) {
    return res.status(503).json({
      error: "Integração com o iFood não configurada neste servidor.",
    });
  }

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true, ifoodMerchantId: true },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Loja não encontrada." });
    }

    if (!tenant.ifoodMerchantId) {
      return res.status(409).json({
        error:
          "Esta loja ainda não está vinculada a uma loja do iFood. " +
          "Conclua a vinculação antes de sincronizar o cardápio.",
      });
    }

    const catalogId = await descobrirCatalogoDefault(tenant.ifoodMerchantId);
    const resumo = await sincronizarCatalogo(
      prisma,
      criarTransporteCatalogo(tenant.ifoodMerchantId, catalogId),
      tenant.id
    );

    console.log(
      `[ifood] cardapio de ${tenantSlug} sincronizado:`,
      JSON.stringify(resumo)
    );
    return res.status(200).json(resumo);
  } catch (error) {
    // A sincronizacao nao e atomica: ela cria categorias e envia itens um a um,
    // gravando o vinculo de cada um assim que da certo. Uma falha no meio deixa
    // o que ja passou gravado, e a proxima execucao retoma de onde parou em vez
    // de recomecar — por isso o erro aqui e informativo, nao um rollback.
    console.error("[ifood] falha ao sincronizar cardapio:", error);
    return res.status(502).json({
      error: "Falha ao sincronizar o cardápio com o iFood.",
      detalhe: (error as Error).message,
    });
  }
};

/**
 * Motivos de cancelamento que o iFood aceita para ESTE pedido.
 *
 * A tela do operador busca aqui antes de oferecer o cancelamento. A lista varia
 * por pedido, entao nao da para fixar no frontend: um motivo chumbado ficaria
 * desatualizado em silencio e seria recusado no envio.
 */
export const listarMotivosDeCancelamento = async (
  req: ExtendedRequest,
  res: Response
) => {
  const { tenantSlug, orderId } = req.params;

  if (!ifoodConfigurado()) {
    return res.status(503).json({
      error: "Integração com o iFood não configurada neste servidor.",
    });
  }

  try {
    const pedido = await prisma.order.findFirst({
      where: { id: Number(orderId), tenant: { slug: tenantSlug } },
      select: { ifoodOrderId: true },
    });

    if (!pedido) {
      return res.status(404).json({ error: "Pedido não encontrado." });
    }
    if (!pedido.ifoodOrderId) {
      return res.status(409).json({
        error: "Este pedido não veio do iFood; o cancelamento é só local.",
      });
    }

    return res.status(200).json(await motivosDeCancelamento(pedido.ifoodOrderId));
  } catch (error) {
    console.error("[ifood] falha ao listar motivos de cancelamento:", error);
    return res.status(502).json({
      error: "Falha ao consultar os motivos de cancelamento no iFood.",
      detalhe: (error as Error).message,
    });
  }
};

/**
 * Tudo o que a tela de Integracao precisa, numa resposta so.
 *
 * A pergunta que a tela responde e uma: "os pedidos do iFood estao chegando
 * aqui?". Quatro coisas precisam ser verdade ao mesmo tempo, e cada uma falha
 * de um jeito diferente e silencioso:
 *
 *   1. o servidor tem credenciais          -> sem isso o worker nem inicia
 *   2. a loja esta vinculada a um merchant -> evento de merchant desconhecido
 *                                             e descartado no worker
 *   3. o merchant responde com estas credenciais -> o vinculo pode apontar
 *                                             para uma loja que perdemos acesso
 *   4. a loja tem forma de pagamento       -> o worker DESCARTA o pedido e
 *                                             confirma o evento; o pedido some
 *
 * Por isso a resposta carrega as quatro, e nao so "conectado: sim/nao".
 *
 * As consultas ao iFood ficam num try proprio: a loja ter sete pedidos
 * recebidos e um fato do NOSSO banco, e nao pode sumir da tela porque a API
 * deles esta fora do ar. Quando a consulta falha, `merchant` vem nulo com o
 * motivo em `erroConsulta` — "nao sei" fica distinto de "nao ha".
 */
export const obterIntegracaoIfood = async (
  req: ExtendedRequest,
  res: Response
) => {
  const { tenantSlug } = req.params;

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true, ifoodMerchantId: true },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Loja não encontrada." });
    }

    const [formasDePagamento, produtosTotal, produtosPublicados, pedidos, ultimo] =
      await Promise.all([
        prisma.formasPagamento.count({ where: { tenantId: tenant.id } }),
        prisma.product.count({
          where: { id_tenant: tenant.id, isComplement: false },
        }),
        prisma.product.count({
          where: {
            id_tenant: tenant.id,
            isComplement: false,
            ifoodItemId: { not: null },
          },
        }),
        prisma.order.count({ where: { id_tenant: tenant.id, origem: "IFOOD" } }),
        prisma.order.findFirst({
          where: { id_tenant: tenant.id, origem: "IFOOD" },
          orderBy: { dataHora_order: "desc" },
          select: { id: true, dataHora_order: true, ifoodDisplayId: true },
        }),
      ]);

    const servidorConfigurado = ifoodConfigurado();

    let merchant: MerchantDetalhe | null = null;
    let situacao: SituacaoOperacao[] = [];
    let erroConsulta: string | null = null;

    if (servidorConfigurado && tenant.ifoodMerchantId) {
      try {
        // Em paralelo: sao duas leituras independentes, e serializa-las
        // dobraria a espera de uma tela que ja depende de rede de terceiro.
        [merchant, situacao] = await Promise.all([
          obterMerchant(tenant.ifoodMerchantId),
          obterSituacao(tenant.ifoodMerchantId),
        ]);
      } catch (e) {
        const erro = e as ErroDoIfood;
        erroConsulta =
          erro.status === 404
            ? "O iFood não reconhece esta loja. O vínculo pode estar errado, ou ela foi removida de lá."
            : erro.status === 403
            ? "Estas credenciais não têm acesso a esta loja no iFood."
            : erro.message || "Falha ao consultar o iFood.";
      }
    }

    return res.status(200).json({
      servidorConfigurado,
      merchantId: tenant.ifoodMerchantId,
      merchant,
      situacao,
      erroConsulta,
      formasDePagamento,
      cardapio: { total: produtosTotal, publicados: produtosPublicados },
      pedidos: {
        total: pedidos,
        ultimo: ultimo
          ? {
              id: ultimo.id,
              em: ultimo.dataHora_order,
              displayId: ultimo.ifoodDisplayId,
            }
          : null,
      },
    });
  } catch (error) {
    console.error("[ifood] falha ao montar o estado da integracao:", error);
    return res.status(500).json({
      error: "Falha ao consultar o estado da integração.",
      detalhe: (error as Error).message,
    });
  }
};

/** As lojas que as credenciais DESTE servidor alcancam, para o lojista escolher. */
export const listarMerchantsDisponiveis = async (
  req: ExtendedRequest,
  res: Response
) => {
  if (!ifoodConfigurado()) {
    return res.status(503).json({
      error: "Integração com o iFood não configurada neste servidor.",
    });
  }

  try {
    return res.status(200).json(await listarMerchants());
  } catch (error) {
    console.error("[ifood] falha ao listar merchants:", error);
    return res.status(502).json({
      error: "Falha ao listar as lojas no iFood.",
      detalhe: (error as Error).message,
    });
  }
};

/**
 * Vincula a loja a um merchant do iFood.
 *
 * Confere no iFood ANTES de gravar. Gravar primeiro e descobrir depois deixaria
 * a tela dizendo "vinculada" enquanto o worker descarta todo evento que chega —
 * e e justamente o silencio desse caminho que esta tela existe para quebrar.
 */
export const vincularMerchantIfood = async (
  req: ExtendedRequest,
  res: Response
) => {
  const { tenantSlug } = req.params;
  const merchantId = String(req.body?.merchantId ?? "").trim();

  if (!merchantId) {
    return res.status(400).json({ error: "Informe a loja do iFood." });
  }

  if (!ifoodConfigurado()) {
    return res.status(503).json({
      error: "Integração com o iFood não configurada neste servidor.",
    });
  }

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true },
    });
    if (!tenant) {
      return res.status(404).json({ error: "Loja não encontrada." });
    }

    let merchant: MerchantDetalhe;
    try {
      merchant = await obterMerchant(merchantId);
    } catch (e) {
      const erro = e as ErroDoIfood;
      if (erro.status === 404) {
        return res.status(404).json({
          error:
            "O iFood não reconhece este identificador. Confira se ele veio da loja certa.",
        });
      }
      if (erro.status === 403) {
        return res.status(403).json({
          error:
            "Estas credenciais não têm acesso a esta loja no iFood. Peça a liberação ao suporte do iFood.",
        });
      }
      throw e;
    }

    // `ifoodMerchantId` e unico no banco, e com razao: duas lojas apontando
    // para o mesmo merchant fariam o worker entregar o pedido para a primeira
    // que o `findUnique` encontrasse — ou seja, para a errada parte das vezes.
    const jaUsado = await prisma.tenant.findUnique({
      where: { ifoodMerchantId: merchantId },
      select: { id: true, nome: true },
    });
    if (jaUsado && jaUsado.id !== tenant.id) {
      return res.status(409).json({
        error: `Esta loja do iFood já está vinculada a "${jaUsado.nome}". Desvincule lá antes.`,
      });
    }

    await prisma.tenant.update({
      where: { id: tenant.id },
      data: { ifoodMerchantId: merchantId },
    });

    console.log(`[ifood] ${tenantSlug} vinculado ao merchant ${merchantId}`);
    return res.status(200).json({ merchantId, merchant });
  } catch (error) {
    console.error("[ifood] falha ao vincular merchant:", error);
    return res.status(502).json({
      error: "Falha ao vincular a loja no iFood.",
      detalhe: (error as Error).message,
    });
  }
};

/**
 * Desfaz o vinculo.
 *
 * Nao apaga pedido nem cardapio: os `ifoodItemId` ja gravados nos produtos
 * continuam la, entao religar a MESMA loja depois nao republica o cardapio
 * inteiro do zero. O que para e a entrada de pedidos novos.
 */
export const desvincularMerchantIfood = async (
  req: ExtendedRequest,
  res: Response
) => {
  const { tenantSlug } = req.params;

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true },
    });
    if (!tenant) {
      return res.status(404).json({ error: "Loja não encontrada." });
    }

    await prisma.tenant.update({
      where: { id: tenant.id },
      data: { ifoodMerchantId: null },
    });

    console.log(`[ifood] ${tenantSlug} desvinculado`);
    return res.status(204).send();
  } catch (error) {
    console.error("[ifood] falha ao desvincular merchant:", error);
    return res.status(500).json({
      error: "Falha ao desvincular a loja.",
      detalhe: (error as Error).message,
    });
  }
};
