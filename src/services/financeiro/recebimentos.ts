import { Prisma } from "@prisma/client";
import { diaDoCaixa, somarDias, type DiaISO } from "./periodo";

/**
 * De um pedido para o dinheiro que ele põe na conta, e QUANDO.
 *
 * VENDA NÃO É CAIXA
 *
 * Vender R$ 100 no crédito hoje não é ter R$ 100 hoje. É ter R$ 97 daqui a
 * trinta dias. Um fluxo de caixa que lança a venda no dia em que ela
 * acontece, pelo valor cheio, mostra um saldo que não existe — e é
 * exatamente nesse saldo que alguém decide comprar carne na sexta.
 *
 * Por isso cada pedido vira UMA entrada, na data em que o dinheiro chega, já
 * líquida do que fica pelo caminho.
 */

/** Pedido cancelado não é venda: não entra em caixa nem em previsão. */
export const STATUS_CANCELADO = "cancelled";

/**
 * Os status em que a venda já se completou.
 *
 * O vocabulário é o do banco, em inglês, e é fechado: `delivered` (entregou)
 * e `pickup_completed` (o cliente retirou). Qualquer outro
 * (`received`, `preparing`, `sent`) é pedido EM ANDAMENTO — vai virar
 * dinheiro quase sempre, mas ainda pode cancelar, e a tela precisa poder
 * dizer quanto do número depende disso.
 */
export const STATUS_CONCLUIDOS = ["delivered", "pickup_completed"] as const;

export type PedidoParaCaixa = {
  id: number;
  preco: number;
  status: string;
  origem: string;
  isTest: boolean;
  dataHora_order: Date;
  formaPagamentoId: number;
  formaPagamentoNome?: string | null;
};

export type RegraDeRecebimentoLida = {
  escopo: "CANAL" | "FORMA_PAGAMENTO";
  chave: string;
  prazoDias: number;
  taxaPercentual: Prisma.Decimal;
};

export type Recebimento = {
  orderId: number;
  /** O dia da VENDA, no fuso da loja. */
  diaDaVenda: DiaISO;
  /** O dia em que o dinheiro cai. Venda + prazo da regra. */
  diaDoCredito: DiaISO;
  bruto: Prisma.Decimal;
  /** O que fica pelo caminho: comissão do canal ou taxa da maquininha. */
  taxa: Prisma.Decimal;
  liquido: Prisma.Decimal;
  origem: string;
  /** `false` = pedido ainda em andamento; o valor depende dele se completar. */
  concluido: boolean;
  /** De onde saiu prazo e taxa. `null` = nenhuma regra cadastrada. */
  regra: RegraDeRecebimentoLida | null;
};

/**
 * Qual regra vale para um pedido — e a ORDEM É A REGRA.
 *
 * O canal vence. Num pedido de iFood quem recebe do cliente e repassa é o
 * iFood, com o ciclo e a comissão dele; a forma de pagamento ali só conta
 * como o cliente pagou o IFOOD, e não diz nada sobre quando o dinheiro chega
 * na loja. Já numa venda de balcão no cartão, quem repassa é a adquirente, e
 * aí a forma de pagamento é que manda.
 */
export function regraDoPedido(
  pedido: Pick<PedidoParaCaixa, "origem" | "formaPagamentoId">,
  regras: RegraDeRecebimentoLida[]
): RegraDeRecebimentoLida | null {
  const porCanal = regras.find(
    (r) => r.escopo === "CANAL" && r.chave === pedido.origem
  );
  if (porCanal) return porCanal;

  return (
    regras.find(
      (r) =>
        r.escopo === "FORMA_PAGAMENTO" &&
        r.chave === String(pedido.formaPagamentoId)
    ) ?? null
  );
}

/**
 * Sem regra cadastrada: dinheiro na hora, sem taxa.
 *
 * É o único padrão que não inventa nada — prazo 0 e taxa 0 descrevem com
 * exatidão uma venda em dinheiro. Chutar "deve ser cartão, D+30" produziria
 * um caixa deslocado por uma suposição que ninguém fez. A tela avisa quais
 * canais estão sem regra para que o padrão seja uma escolha, não um
 * esquecimento.
 */
const SEM_REGRA = { prazoDias: 0, taxa: new Prisma.Decimal(0) };

export function recebimentoDoPedido(
  pedido: PedidoParaCaixa,
  regras: RegraDeRecebimentoLida[]
): Recebimento | null {
  // Pedido de teste nunca é dinheiro. É a primeira exclusão porque é a que
  // mais engana: são pedidos completos, com valor e status normais.
  if (pedido.isTest) return null;
  if (pedido.status === STATUS_CANCELADO) return null;

  const regra = regraDoPedido(pedido, regras);
  const prazoDias = regra?.prazoDias ?? SEM_REGRA.prazoDias;
  const percentual = regra?.taxaPercentual ?? SEM_REGRA.taxa;

  // `preco` é Float no banco; a string de 2 casas evita herdar o ruído do
  // binário numa conta que vai virar saldo.
  const bruto = new Prisma.Decimal(pedido.preco.toFixed(2));
  const taxa = bruto.mul(percentual).div(100).toDecimalPlaces(2);

  const diaDaVenda = diaDoCaixa(pedido.dataHora_order);

  return {
    orderId: pedido.id,
    diaDaVenda,
    diaDoCredito: somarDias(diaDaVenda, prazoDias),
    bruto,
    taxa,
    liquido: bruto.sub(taxa),
    origem: pedido.origem,
    concluido: (STATUS_CONCLUIDOS as readonly string[]).includes(pedido.status),
    regra,
  };
}

export function recebimentosDosPedidos(
  pedidos: PedidoParaCaixa[],
  regras: RegraDeRecebimentoLida[]
): Recebimento[] {
  return pedidos
    .map((p) => recebimentoDoPedido(p, regras))
    .filter((r): r is Recebimento => r !== null);
}
