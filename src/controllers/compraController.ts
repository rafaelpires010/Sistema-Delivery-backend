import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { precoPorInsumo } from "../services/estoque/precoDeReferencia";
import {
  descontarEstoque,
  explodirAteAComprar,
  type FichaDeInsumo,
  type FichaDeProduto,
  type PlanoDeItem,
} from "../services/estoque/planejarCompra";

/**
 * Plano de compra: "quero produzir N de cada" vira "compre isto".
 *
 * Tudo em uma resposta so, e nao uma chamada por produto: a explosao precisa
 * das fichas de TODOS os insumos produzidos para descer ate a folha, e o
 * frontend pedindo uma a uma faria N+1 requisicoes para montar o mesmo numero.
 *
 * Decimal nunca passa por `number` — nem aqui nem na resposta, que serializa
 * com `.toString()`. Arredondar no meio de uma conta de compra e como a lista
 * fica errada por alguns gramas em cada linha e por quilos no total.
 */
export const planejarCompra = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const corpo = req.body ?? {};

  const itens: PlanoDeItem[] = Array.isArray(corpo.itens)
    ? corpo.itens
        .map((i: any) => ({
          productId: Number(i?.productId),
          quantidade: Number(i?.quantidade),
        }))
        .filter(
          (i: PlanoDeItem) =>
            Number.isInteger(i.productId) &&
            Number.isFinite(i.quantidade) &&
            i.quantidade > 0
        )
    : [];

  const considerarMinimo = corpo.considerarMinimo === true;

  if (itens.length === 0) {
    return res
      .status(400)
      .json({ error: "Informe ao menos um produto com quantidade." });
  }

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true },
    });
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const idsDoPlano = [...new Set(itens.map((i) => i.productId))];

    // Os produtos do plano precisam ser DESTA loja: `productId` vem do corpo
    // da requisicao, e sem este filtro o plano de uma loja poderia ser montado
    // com a ficha de outra.
    const produtos = await prisma.product.findMany({
      where: { id: { in: idsDoPlano }, id_tenant: tenant.id },
      select: { id: true, nome: true },
    });
    const nomeDoProduto = new Map(produtos.map((p) => [p.id, p.nome]));

    const doTenant = itens.filter((i) => nomeDoProduto.has(i.productId));
    if (doTenant.length === 0) {
      return res
        .status(400)
        .json({ error: "Nenhum dos produtos informados pertence a esta loja." });
    }

    // Todas as fichas do tenant de uma vez: as de produto para comecar a
    // explosao, as de insumo para descer por ela.
    const [fichas, insumos, custos] = await Promise.all([
      prisma.fichaTecnica.findMany({
        where: { tenantId: tenant.id },
        include: { itens: true },
      }),
      prisma.insumo.findMany({
        where: { tenantId: tenant.id },
        include: { saldo: true, fornecedorPadrao: { select: { id: true, nome: true } } },
      }),
      precoPorInsumo(tenant.id),
    ]);

    const fichasDeProduto = new Map<number, FichaDeProduto>();
    const fichasDeInsumo = new Map<number, FichaDeInsumo>();
    for (const f of fichas) {
      const linhas = f.itens.map((i) => ({
        insumoId: i.insumoId,
        quantidade: i.quantidade,
      }));
      if (f.productId !== null) {
        fichasDeProduto.set(f.productId, { productId: f.productId, itens: linhas });
      } else if (f.insumoId !== null) {
        fichasDeInsumo.set(f.insumoId, {
          insumoId: f.insumoId,
          rendimento: f.rendimento,
          itens: linhas,
        });
      }
    }

    const porId = new Map(insumos.map((i) => [i.id, i]));
    const ehProduzido = (insumoId: number) =>
      porId.get(insumoId)?.tipo === "PRODUZIDO";

    const explosao = explodirAteAComprar(
      doTenant,
      fichasDeProduto,
      fichasDeInsumo,
      ehProduzido
    );

    const linhas = descontarEstoque(
      explosao.necessidade,
      new Map(insumos.map((i) => [i.id, i.saldo?.quantidade ?? new Prisma.Decimal(0)])),
      new Map(insumos.map((i) => [i.id, i.estoqueMinimo])),
      considerarMinimo
    );

    let totalEstimado = new Prisma.Decimal(0);
    let algumCustoDesconhecido = false;

    const detalhadas = linhas
      .map((linha) => {
        const insumo = porId.get(linha.insumoId);
        const preco = custos.get(linha.insumoId) ?? null;
        /**
         * Custo DESCONHECIDO e diferente de custo zero. Insumo sem entrada de
         * compra E sem preco informado nao tem custo; somar zero no total
         * faria a lista prometer um gasto menor do que o real.
         */
        const custoConhecido = preco !== null && preco.valor.greaterThan(0);
        const subtotal = custoConhecido ? linha.aComprar.mul(preco!.valor) : null;

        if (linha.aComprar.greaterThan(0)) {
          if (subtotal) totalEstimado = totalEstimado.add(subtotal);
          else algumCustoDesconhecido = true;
        }

        return {
          insumoId: linha.insumoId,
          nome: insumo?.nome ?? `Insumo ${linha.insumoId}`,
          unidadeBase: insumo?.unidadeBase ?? "",
          tipo: insumo?.tipo ?? null,
          necessario: linha.necessario.toString(),
          saldo: linha.saldo.toString(),
          aComprar: linha.aComprar.toString(),
          custoMedio: custoConhecido ? preco!.valor.toString() : null,
          /**
           * De onde veio o numero. Um total apoiado em precos informados a
           * mao e uma estimativa diferente de um apoiado no que a loja
           * pagou — e quem leva a lista ao fornecedor precisa saber qual.
           */
          origemDoCusto: custoConhecido ? preco!.origem : null,
          subtotal: subtotal ? subtotal.toString() : null,
          fornecedor: insumo?.fornecedorPadrao
            ? { id: insumo.fornecedorPadrao.id, nome: insumo.fornecedorPadrao.nome }
            : null,
          semReceita: explosao.produzidosSemReceita.includes(linha.insumoId),
        };
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

    return res.status(200).json({
      linhas: detalhadas,
      // Produto planejado que nao consome nada. Omitir isso faria o lojista
      // comprar para 100 e descobrir no fogao que faltou metade.
      produtosSemFicha: explosao.produtosSemFicha.map((id) => ({
        id,
        nome: nomeDoProduto.get(id) ?? `Produto ${id}`,
      })),
      totalEstimado: totalEstimado.toString(),
      custoIncompleto: algumCustoDesconhecido,
      considerarMinimo,
    });
  } catch (error) {
    console.error("[compra] falha ao planejar:", error);
    return res.status(500).json({
      error: "Falha ao montar o plano de compra.",
      detalhe: (error as Error).message,
    });
  }
};
