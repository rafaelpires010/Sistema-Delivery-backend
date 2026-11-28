import { prisma } from "../../lib/prisma";
import type { MovimentoDeCaixa } from "./fluxoDeCaixa";
import {
  ocorrenciasNoIntervalo,
  semAsMaterializadas,
  type MoldeDeDespesa,
} from "./ocorrenciasFixas";
import { recebimentosDosPedidos, type RegraDeRecebimentoLida } from "./recebimentos";
import { ehDinheiro } from "./dinheiro";
import {
  dataDoDia,
  diaDeData,
  diaDoCaixa,
  primeiroDoMes,
  somarDias,
  type DiaISO,
} from "./periodo";

/**
 * Lê as quatro fontes do caixa e devolve uma lista só.
 *
 * É o único lugar com I/O do módulo: tudo que decide alguma coisa mora nas
 * funções puras ao lado, testadas sem banco. Aqui só se busca e se traduz.
 *
 * LIMITE CONHECIDO: para dar o saldo inicial, isto lê todo o histórico
 * realizado até `ate` — todo pedido, toda compra, todo lançamento pago. Numa
 * loja com anos de operação isso vira uma consulta grande, e a saída é
 * guardar um saldo de fechamento por mês e ler só a partir dele. Enquanto o
 * volume for de milhares de linhas, somar na leitura é mais simples e nunca
 * fica desatualizado.
 */

/** Rótulo das saídas que vêm do estoque. Não é CategoriaFinanceira: */
/** a compra não é classificada pelo lojista, ela já nasce com um nome. */
export const CATEGORIA_COMPRAS = "Compra de insumos";
export const CATEGORIA_VENDAS = "Vendas";

export async function carregarMovimentos(
  tenantId: number,
  de: DiaISO,
  ate: DiaISO,
  hoje: DiaISO
): Promise<MovimentoDeCaixa[]> {
  // Um dia de folga nas duas pontas do filtro de pedidos: `dataHora_order` é
  // instante em UTC e o dia de caixa é em UTC-3, então um pedido do dia
  // `ate` pode estar gravado já no dia seguinte. O corte exato acontece
  // depois, sobre o dia de caixa.
  const limitePedidos = dataDoDia(somarDias(ate, 2));

  const [pedidos, regras, compras, lancamentos, moldes] = await Promise.all([
    prisma.order.findMany({
      where: { id_tenant: tenantId, dataHora_order: { lt: limitePedidos } },
      select: {
        id: true,
        preco: true,
        status: true,
        origem: true,
        isTest: true,
        dataHora_order: true,
        formaPagamentoId: true,
        // `tipo` e o que separa a gaveta do banco. `nome` e so rotulo: uma
        // loja pode chamar a forma de "Dinheiro na entrega".
        formaPagamento: { select: { nome: true, tipo: true } },
      },
    }),
    prisma.regraDeRecebimento.findMany({ where: { tenantId } }),
    prisma.stockMovement.findMany({
      where: {
        tenantId,
        tipo: "ENTRADA_COMPRA",
        created_at: { lt: dataDoDia(somarDias(ate, 2)) },
      },
      select: {
        id: true,
        quantidade: true,
        custoUnitario: true,
        created_at: true,
        insumo: { select: { nome: true } },
        lote: { select: { fornecedor: { select: { nome: true } } } },
      },
    }),
    prisma.lancamento.findMany({
      where: {
        tenantId,
        OR: [
          { pagoEm: { lte: dataDoDia(ate) } },
          { pagoEm: null, vencimento: { lte: dataDoDia(ate) } },
          /**
           * Ocorrencia de despesa fixa com competencia no periodo, QUALQUER
           * que seja a data de pagamento.
           *
           * Sem este ramo, o aluguel de marco pago em maio nao seria lido ao
           * olhar marco (pagoEm esta depois do fim do periodo e os dois
           * primeiros ramos nao o alcancam) — e a ocorrencia virtual de
           * marco voltaria a aparecer como "a pagar" numa conta que ja foi
           * paga. Ela e lida so para o `semAsMaterializadas`: o movimento
           * dela cai em maio e o filtro de periodo o descarta.
           */
          {
            despesaFixaId: { not: null },
            competencia: {
              gte: dataDoDia(primeiroDoMes(de)),
              lte: dataDoDia(ate),
            },
          },
        ],
      },
      include: { categoria: { select: { nome: true } }, fornecedor: { select: { nome: true } } },
    }),
    prisma.despesaFixa.findMany({
      where: { tenantId, ativo: true },
      include: { categoria: { select: { nome: true } } },
    }),
  ]);

  const movimentos: MovimentoDeCaixa[] = [];

  // ---------- 1. VENDAS ----------
  const regrasLidas: RegraDeRecebimentoLida[] = regras.map((r) => ({
    escopo: r.escopo,
    chave: r.chave,
    prazoDias: r.prazoDias,
    taxaPercentual: r.taxaPercentual,
  }));

  // `Recebimento` nao carrega a forma de pagamento — ele responde "quanto e
  // quando", nao "por onde". O vinculo volta aqui pelo id do pedido.
  const pedidoEmDinheiro = new Map(
    pedidos.map((p) => [p.id, ehDinheiro(p.formaPagamento?.tipo)])
  );

  for (const recebimento of recebimentosDosPedidos(pedidos, regrasLidas)) {
    movimentos.push({
      chave: `venda:${recebimento.orderId}`,
      dia: recebimento.diaDoCredito,
      tipo: "ENTRADA",
      origem: "VENDA",
      descricao:
        recebimento.diaDoCredito === recebimento.diaDaVenda
          ? `Pedido #${recebimento.orderId} · ${recebimento.origem}`
          : `Pedido #${recebimento.orderId} · ${recebimento.origem} · venda em ${recebimento.diaDaVenda}`,
      valor: recebimento.liquido,
      // O dinheiro cai na data do crédito. Antes disso é a receber, mesmo
      // que o pedido já tenha sido entregue há semanas.
      realizado: recebimento.diaDoCredito <= hoje && recebimento.concluido,
      categoria: CATEGORIA_VENDAS,
      fornecedor: null,
      taxa: recebimento.taxa.isZero() ? null : recebimento.taxa,
      referenciaId: recebimento.orderId,
      emDinheiro: pedidoEmDinheiro.get(recebimento.orderId) ?? false,
    });
  }

  // ---------- 2. COMPRAS DE INSUMO ----------
  for (const c of compras) {
    const valor = c.quantidade.mul(c.custoUnitario).toDecimalPlaces(2);
    // Compra de valor zero existe (ajuste de entrada sem nota) e não é saída
    // de caixa: lançá-la poluiria o extrato com linhas de R$ 0,00.
    if (valor.isZero()) continue;
    movimentos.push({
      chave: `compra:${c.id}`,
      dia: diaDoCaixa(c.created_at),
      tipo: "SAIDA",
      origem: "COMPRA_INSUMO",
      descricao: `Compra · ${c.insumo.nome}`,
      valor,
      // A compra já aconteceu quando foi lançada no estoque. Prazo de
      // pagamento a fornecedor não é modelado ainda — ver DESIGN.md.
      realizado: true,
      categoria: CATEGORIA_COMPRAS,
      fornecedor: c.lote?.fornecedor?.nome ?? null,
      taxa: null,
      referenciaId: c.id,
      // `Compra` nao guarda forma de pagamento, entao a compra NAO entra no
      // saldo da gaveta. Chutar `true` faria a conferencia do dia acusar uma
      // falta inventada; `false` deixa o saldo da gaveta otimista quando a
      // loja paga a feira em especie. Escolhido o erro que a tela consegue
      // avisar — ver o aviso no dialogo de ajuste.
      emDinheiro: false,
    });
  }

  // ---------- 3. LANÇAMENTOS DIGITADOS ----------
  for (const l of lancamentos) {
    movimentos.push({
      chave: `lancamento:${l.id}`,
      // Pago: o dia em que o dinheiro mexeu. Em aberto: o dia em que deve
      // mexer. É a diferença que faz a conta de março paga em abril pesar
      // em abril no caixa e em março na lista do que se devia.
      dia: diaDeData(l.pagoEm ?? l.vencimento),
      tipo: l.tipo,
      /**
       * A ocorrencia de uma divida fixa continua sendo divida fixa depois de
       * paga. Ela vira um `Lancamento` porque e assim que o pagamento e
       * gravado, mas marca-la como "Lancamento" no extrato apagaria de onde
       * ela veio — e o lojista procuraria em Contas a Pagar o aluguel que
       * so existe no cadastro de Dividas Fixas.
       */
      origem: l.despesaFixaId !== null ? "DESPESA_FIXA" : "LANCAMENTO",
      descricao: l.descricao,
      valor: l.valor,
      realizado: l.pagoEm !== null,
      categoria: l.categoria?.nome ?? null,
      fornecedor: l.fornecedor?.nome ?? null,
      taxa: null,
      referenciaId: l.id,
      emDinheiro: l.emDinheiro,
    });
  }

  // ---------- 4. DÍVIDAS FIXAS AINDA NÃO LANÇADAS ----------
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
  const nomeDaCategoria = new Map(
    moldes.map((m) => [m.id, m.categoria?.nome ?? null])
  );

  const virtuais = semAsMaterializadas(
    ocorrenciasNoIntervalo(moldesLidos, de, ate),
    lancamentos.map((l) => ({
      despesaFixaId: l.despesaFixaId,
      competencia: l.competencia ? diaDeData(l.competencia) : null,
    }))
  );

  for (const o of virtuais) {
    movimentos.push({
      chave: `fixa:${o.despesaFixaId}:${o.competencia}`,
      dia: o.vencimento,
      tipo: "SAIDA",
      origem: "DESPESA_FIXA",
      descricao: o.nome,
      valor: o.valor,
      // Nunca realizada: se tivesse sido paga, existiria como Lancamento e
      // `semAsMaterializadas` a teria tirado daqui.
      realizado: false,
      categoria: nomeDaCategoria.get(o.despesaFixaId) ?? null,
      fornecedor: null,
      taxa: null,
      referenciaId: o.despesaFixaId,
      // Ocorrencia que ninguem pagou ainda nao saiu de gaveta nenhuma. Ela
      // nunca e `realizado`, entao isto nem chega a somar — fica explicito
      // para que o dia do pagamento (que vira Lancamento) seja quem decide.
      emDinheiro: false,
    });
  }

  return movimentos;
}
