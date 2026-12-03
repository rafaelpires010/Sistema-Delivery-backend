import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { carregarContextoDeCusto } from "../estoque/contextoDeCusto";
import { custoUnitarioPorProduto } from "../estoque/custoDeProducao";
import { somenteValores } from "../estoque/precoDeReferencia";
import {
  ocorrenciasNoIntervalo,
  semAsMaterializadas,
  type MoldeDeDespesa,
} from "./ocorrenciasFixas";
import { recebimentoDoPedido, type RegraDeRecebimentoLida } from "./recebimentos";
import { dataDoDia, diaDeData, diaDoCaixa, somarDias, type DiaISO } from "./periodo";
import type { EntradaDeResultado, ItemVendido } from "./resultado";

/**
 * Busca o que a DRE precisa. O calculo fica em `resultado.ts`, sem banco.
 *
 * DE ONDE SAI O CUSTO DO QUE FOI VENDIDO
 *
 * Duas fontes, e a melhor vence:
 *
 *   ESTOQUE  os movimentos SAIDA_VENDA do pedido. E o custo HISTORICO, o que
 *            aquele hamburguer custou NAQUELE dia. E a resposta certa.
 *   FICHA    receita x preco de insumo de HOJE. E uma estimativa: se a carne
 *            subiu 30% desde a venda, o CMV de marco sai com o preco de
 *            novembro.
 *
 * O razao so tem o custo por INSUMO e por pedido, nunca por item do pedido —
 * nao ha como atribuir um grama de cebola ao lanche A e nao ao B. Por isso,
 * quando o custo vem do estoque, o pedido inteiro vira UMA linha; quando vem
 * da ficha, cada item vira a sua. As duas contagens aparecem na tela para
 * que "custo conhecido em 8 de 12" seja legivel.
 */

export type DadosDoResultado = EntradaDeResultado & {
  /** `true` quando alguma linha usou preco de insumo de hoje, e nao historico. */
  temEstimativa: boolean;
};

export async function carregarResultado(
  tenantId: number,
  de: DiaISO,
  ate: DiaISO
): Promise<DadosDoResultado> {
  // Folga de fuso nas pontas: `dataHora_order` e instante em UTC e o dia de
  // caixa e em UTC-3. O corte exato acontece depois, sobre o dia de caixa.
  const [pedidos, regras, contexto, compras, lancamentos, moldes, categoriasProLabore] =
    await Promise.all([
    prisma.order.findMany({
      where: {
        id_tenant: tenantId,
        isTest: false,
        status: { not: "cancelled" },
        dataHora_order: {
          gte: dataDoDia(somarDias(de, -2)),
          lt: dataDoDia(somarDias(ate, 2)),
        },
      },
      select: {
        id: true,
        preco: true,
        status: true,
        origem: true,
        isTest: true,
        dataHora_order: true,
        formaPagamentoId: true,
        products: {
          select: {
            id_produto: true,
            nome_produto: true,
            quantidade: true,
          },
        },
      },
    }),
    prisma.regraDeRecebimento.findMany({ where: { tenantId } }),
    carregarContextoDeCusto(tenantId),
    prisma.stockMovement.findMany({
      where: {
        tenantId,
        tipo: "ENTRADA_COMPRA",
        created_at: {
          gte: dataDoDia(somarDias(de, -2)),
          lt: dataDoDia(somarDias(ate, 2)),
        },
      },
      select: { quantidade: true, custoUnitario: true, created_at: true },
    }),
    prisma.lancamento.findMany({
      where: {
        tenantId,
        vencimento: { gte: dataDoDia(de), lte: dataDoDia(ate) },
      },
      select: {
        tipo: true,
        valor: true,
        despesaFixaId: true,
        competencia: true,
        categoriaId: true,
      },
    }),
    prisma.despesaFixa.findMany({ where: { tenantId, ativo: true } }),
    /**
     * As categorias que o lojista marcou como pro-labore.
     *
     * Nenhuma marcada devolve lista vazia, e ai o pro-labore sai zero — que
     * e o mesmo numero que sairia antes desta funcionalidade existir. A tela
     * distingue "nao tirei nada" de "nao disse ainda qual e", porque so ela
     * sabe se existe categoria marcada.
     */
    prisma.categoriaFinanceira.findMany({
      where: { tenantId, tipo: "SAIDA", proLabore: true },
      select: { id: true },
    }),
  ]);

  const idsDeProLabore = new Set(categoriasProLabore.map((c) => c.id));
  const ehProLabore = (categoriaId: number | null) =>
    categoriaId !== null && idsDeProLabore.has(categoriaId);

  // Só os pedidos cujo DIA DE CAIXA caiu mesmo no período.
  const doPeriodo = pedidos.filter((p) => {
    const dia = diaDoCaixa(p.dataHora_order);
    return dia >= de && dia <= ate;
  });

  const regrasLidas: RegraDeRecebimentoLida[] = regras.map((r) => ({
    escopo: r.escopo,
    chave: r.chave,
    prazoDias: r.prazoDias,
    taxaPercentual: r.taxaPercentual,
  }));

  // ---------- receita e deduções ----------
  const vendas = doPeriodo.flatMap((p) => {
    const recebimento = recebimentoDoPedido(
      { ...p, formaPagamentoNome: null },
      regrasLidas
    );
    // `null` só acontece para teste/cancelado, já filtrados na consulta.
    return recebimento
      ? [{ orderId: p.id, bruto: recebimento.bruto, taxa: recebimento.taxa }]
      : [];
  });

  // ---------- custo do que foi vendido ----------
  const idsDeProduto = [
    ...new Set(
      doPeriodo.flatMap((p) =>
        p.products.map((i) => i.id_produto).filter((id): id is number => id !== null)
      )
    ),
  ];

  const custos = custoUnitarioPorProduto(
    idsDeProduto,
    contexto.fichasDeProduto,
    contexto.fichasDeInsumo,
    contexto.ehProduzido,
    somenteValores(contexto.precos)
  );
  const custoDoProduto = new Map(
    custos.map((c) => [
      c.productId,
      {
        // Receita sem nenhum insumo precificado não é custo zero: é custo
        // desconhecido. Mesma regra da tela de custo do produto.
        valor:
          c.semFicha ||
          (c.insumosUsados.length > 0 &&
            c.insumosSemPreco.length === c.insumosUsados.length)
            ? null
            : c.custoUnitario,
        // Parte dos insumos sem preço: o custo é um piso, e o lucro que
        // sair dele é um teto.
        incompleto: c.insumosSemPreco.length > 0,
      },
    ])
  );

  // O razão, quando existe: custo histórico por pedido.
  const movimentosDeVenda = await prisma.stockMovement.findMany({
    where: {
      tenantId,
      tipo: "SAIDA_VENDA",
      orderId: { in: doPeriodo.map((p) => p.id) },
    },
    select: { orderId: true, quantidade: true, custoUnitario: true },
  });

  const custoDoRazao = new Map<number, Prisma.Decimal>();
  for (const m of movimentosDeVenda) {
    if (m.orderId === null) continue;
    const atual = custoDoRazao.get(m.orderId) ?? new Prisma.Decimal(0);
    custoDoRazao.set(m.orderId, atual.add(m.quantidade.mul(m.custoUnitario)));
  }

  const itens: ItemVendido[] = [];
  let temEstimativa = false;

  for (const p of doPeriodo) {
    const doRazao = custoDoRazao.get(p.id);
    if (doRazao !== undefined) {
      // O razão não atribui custo a item: o pedido inteiro vira uma linha.
      itens.push({
        orderId: p.id,
        nome: `Pedido #${p.id}`,
        quantidade: 1,
        custoTotal: doRazao.toDecimalPlaces(2),
        // O razão registra o que de fato saiu do estoque: não há parte
        // faltando.
        custoIncompleto: false,
        origemDoCusto: "ESTOQUE",
      });
      continue;
    }

    for (const i of p.products) {
      const custo = i.id_produto !== null ? custoDoProduto.get(i.id_produto) : undefined;
      // `undefined` = produto que não existe mais no catálogo (apagado ou
      // trocado). `valor: null` = existe, mas sem receita ou sem preço de
      // insumo. Os dois são custo desconhecido, e nenhum dos dois é zero.
      const unitario = custo?.valor ?? null;
      const conhecido = unitario !== null;
      if (conhecido) temEstimativa = true;
      itens.push({
        orderId: p.id,
        nome: i.nome_produto,
        quantidade: i.quantidade,
        custoTotal: conhecido ? unitario.mul(i.quantidade).toDecimalPlaces(2) : null,
        custoIncompleto: conhecido ? custo!.incompleto : false,
        origemDoCusto: conhecido ? "FICHA" : null,
      });
    }
  }

  // ---------- despesas ----------
  const moldesLidos: MoldeDeDespesa[] = moldes.map((m) => ({
    id: m.id,
    nome: m.nome,
    valor: m.valor,
    diaVencimento: m.diaVencimento,
    inicio: diaDeData(m.inicio),
    fim: m.fim ? diaDeData(m.fim) : null,
    ativo: m.ativo,
    categoriaId: m.categoriaId,
  }));

  const virtuais = semAsMaterializadas(
    ocorrenciasNoIntervalo(moldesLidos, de, ate),
    lancamentos.map((l) => ({
      despesaFixaId: l.despesaFixaId,
      competencia: l.competencia ? diaDeData(l.competencia) : null,
    }))
  );

  const zero = new Prisma.Decimal(0);

  /**
   * A despesa fixa entra pelo VENCIMENTO, paga ou não.
   *
   * O resultado é por competência: o aluguel de março pesa em março mesmo
   * que só seja pago em maio. É o oposto do Fluxo de Caixa, que o conta no
   * dia do pagamento — as duas telas respondem perguntas diferentes.
   */
  const fixasMaterializadas = lancamentos
    .filter(
      (l) =>
        l.tipo === "SAIDA" && l.despesaFixaId !== null && !ehProLabore(l.categoriaId),
    )
    .reduce((a, l) => a.add(l.valor), zero);
  const despesasFixas = virtuais
    .filter((o) => !ehProLabore(o.categoriaId))
    .reduce((a, o) => a.add(o.valor), zero)
    .add(fixasMaterializadas);

  const despesasVariaveis = lancamentos
    .filter(
      (l) =>
        l.tipo === "SAIDA" && l.despesaFixaId === null && !ehProLabore(l.categoriaId),
    )
    .reduce((a, l) => a.add(l.valor), zero);

  /**
   * O pro-labore some das duas linhas acima e vira a sua.
   *
   * Pega os dois jeitos de tira-lo: a retirada mensal cadastrada como divida
   * fixa (que entra pelo vencimento, paga ou nao, como toda fixa) e a
   * retirada avulsa digitada na mao. Quem so pega o molde perde o mes em que
   * o dono tirou um extra; quem so pega o lancamento perde o mes que ainda
   * nao foi pago — e nos dois casos o dinheiro reaparece como lucro.
   */
  const proLabore = virtuais
    .filter((o) => ehProLabore(o.categoriaId))
    .reduce((a, o) => a.add(o.valor), zero)
    .add(
      lancamentos
        .filter((l) => l.tipo === "SAIDA" && ehProLabore(l.categoriaId))
        .reduce((a, l) => a.add(l.valor), zero),
    );

  const outrasReceitas = lancamentos
    .filter((l) => l.tipo === "ENTRADA")
    .reduce((a, l) => a.add(l.valor), zero);

  // ---------- compras de insumo (informativo, fora da conta) ----------
  // A janela da consulta tem folga de fuso; o corte exato e pelo dia de
  // caixa, como nos pedidos.
  const comprasDeInsumo = compras
    .filter((c) => {
      const dia = diaDoCaixa(c.created_at);
      return dia >= de && dia <= ate;
    })
    .reduce((a, c) => a.add(c.quantidade.mul(c.custoUnitario)), zero)
    .toDecimalPlaces(2);

  return {
    vendas,
    itens,
    outrasReceitas,
    despesasFixas,
    despesasVariaveis,
    proLabore,
    comprasDeInsumo,
    temEstimativa,
  };
}
