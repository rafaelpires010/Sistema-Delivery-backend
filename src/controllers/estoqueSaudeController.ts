import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { reconciliar } from "../services/estoque/reconciliacao";

export const getReconciliacao = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const divergencias = await reconciliar(tenant.id);

    // Agrupado por nível para a mensagem dizer ONDE está o problema —
    // "divergencias" continua um array plano (contrato com o frontend,
    // que já declara Divergencia[] e renderiza saldo/razao direto dela).
    const porNivel = {
      LOTE: divergencias.filter((d) => d.nivel === "LOTE"),
      INSUMO: divergencias.filter((d) => d.nivel === "INSUMO"),
      RAZAO: divergencias.filter((d) => d.nivel === "RAZAO"),
    };
    const integro = divergencias.length === 0;
    const mensagem = integro
      ? "Estoque íntegro."
      : `Divergência encontrada: ${porNivel.LOTE.length} em lote, ` +
        `${porNivel.INSUMO.length} em insumo, ${porNivel.RAZAO.length} em razão.`;

    // 409 quando há divergência: é anomalia que exige ação, não um 200
    // com um campo que ninguém olha. Só relata — nenhuma escrita em
    // Stock ou StockLote acontece aqui nem dentro de reconciliar().
    return res.status(integro ? 200 : 409).json({
      integro,
      mensagem,
      divergencias,
      porNivel,
    });
  } catch (e) {
    console.error("Erro ao reconciliar estoque:", e);
    return res.status(500).json({ error: "Erro ao reconciliar estoque." });
  }
};

export const getAlertas = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const insumos = await prisma.insumo.findMany({
      where: { tenantId: tenant.id, ativo: true },
      include: { saldo: true },
    });

    const negativos: any[] = [];
    const abaixoDoMinimo: any[] = [];

    for (const i of insumos) {
      const qtd = i.saldo?.quantidade;
      if (!qtd) continue;
      const linha = {
        insumoId: i.id, nome: i.nome, unidadeBase: i.unidadeBase,
        quantidade: qtd.toString(), estoqueMinimo: i.estoqueMinimo.toString(),
      };
      if (qtd.lessThan(0)) negativos.push(linha);
      else if (qtd.lessThan(i.estoqueMinimo)) abaixoDoMinimo.push(linha);
    }

    // Produto ativo sem ficha vende sem baixar nada — é furo silencioso
    // de inventário, então entra como alerta.
    const semFicha = await prisma.product.findMany({
      where: { id_tenant: tenant.id, ativo: true, fichaTecnica: null },
      select: { id: true, nome: true },
    });

    // Quem o lojista ligou mas o saldo derrubou. É o alerta que faltava: a
    // consequência de `disponivel` acontecia na vitrine do cliente e em
    // lugar nenhum do painel, então o cardápio esvaziava em silêncio. Vem
    // mesmo com a política desligada — aí é previsão ("é isto que você
    // perderia se ligasse"), não um problema em curso.
    const foraDoCardapio = await prisma.product.findMany({
      where: {
        id_tenant: tenant.id,
        ativo: true,
        disponivel: false,
        isComplement: false,
      },
      select: { id: true, nome: true },
      orderBy: { nome: "asc" },
    });

    return res.json({
      negativos,
      abaixoDoMinimo,
      produtosSemFicha: semFicha,
      foraDoCardapioPorEstoque: foraDoCardapio,
      // Vai junto porque muda o SENTIDO da lista acima. Com a politica
      // ligada, insumo negativo e produto fora do ar; desligada, e so um
      // aviso de contagem atrasada. Quem le a tela precisa das duas coisas.
      estoqueFechaCardapio: tenant.estoqueFechaCardapio,
    });
  } catch (e) {
    console.error("Erro ao buscar alertas de estoque:", e);
    return res.status(500).json({ error: "Erro ao buscar alertas de estoque." });
  }
};

/**
 * Liga ou desliga o estoque como semaforo do cardapio.
 *
 * Fica aqui, e nao em Establishment, porque a pergunta que ela responde e a
 * mesma da tela de saude: "o que o saldo esta fazendo com a minha vitrine?".
 */
export const definirEstoqueFechaCardapio = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const { fechar } = req.body ?? {};

    // Booleano estrito: aceitar "false" string ou 0 faria a loja sumir do ar
    // por um corpo mal montado, que e exatamente o erro caro aqui.
    if (typeof fechar !== "boolean") {
      return res
        .status(400)
        .json({ error: "Informe 'fechar' como true ou false." });
    }

    const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    await prisma.tenant.update({
      where: { id: tenant.id },
      data: { estoqueFechaCardapio: fechar },
    });

    // Nenhum recalculo: `Product.disponivel` nao muda de valor, muda de peso.
    // Produto que voltou ao cardapio volta no proximo GET, sem escrita.
    return res.json({
      estoqueFechaCardapio: fechar,
      mensagem: fechar
        ? "A partir de agora, produto sem insumo sai do cardápio."
        : "A partir de agora, o cardápio continua no ar mesmo sem saldo de insumo.",
    });
  } catch (e) {
    console.error("Erro ao definir política de estoque no cardápio:", e);
    return res.status(500).json({ error: "Erro ao salvar a política." });
  }
};
