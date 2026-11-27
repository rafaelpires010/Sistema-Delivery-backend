import { Prisma } from "@prisma/client";

/**
 * A venda de balcao: o cliente esta na frente, paga e leva.
 *
 * POR QUE NAO E UM PEDIDO DE DELIVERY COM ENDERECO VAZIO
 *
 * A esteira de delivery existe para o tempo entre o pedido e a entrega —
 * recebido, em preparo, saiu para entrega, entregue. No balcao esse tempo
 * nao existe: quando a venda e registrada, ela ja aconteceu. Um pedido de
 * balcao na esteira ficaria parado em "recebido" para sempre, ou obrigaria
 * alguem a arrasta-lo por quatro colunas depois do cliente ja ter ido
 * embora.
 *
 * ENTAO E O MESMO `Order`, COM OUTRA ORIGEM E JA CONCLUIDO. Mesma tabela
 * porque e a mesma coisa para tudo que vem depois: baixa de estoque,
 * faturamento, custo, relatorio de produtos. Uma tabela separada obrigaria
 * cada uma dessas contas a somar duas fontes — e a primeira que esquecesse
 * passaria a mentir em silencio.
 */

/** O que distingue a venda de balcao de um pedido de delivery. */
export const ORIGEM_BALCAO = "BALCAO";

/**
 * Nasce concluida. `pickup_completed` e nao um status novo: e exatamente o
 * que aconteceu (o cliente levou), ja e um dos status que o financeiro conta
 * como receita realizada, e nenhuma tela precisa aprender outra palavra.
 */
export const STATUS_BALCAO = "pickup_completed";

export type ItemDeBalcao = {
  productId: number;
  quantidade: number;
  /** Ids das opcoes escolhidas nos grupos de complemento do produto. */
  complementIds: number[];
};

export type VendaLida = {
  formaPagamentoId: number;
  itens: ItemDeBalcao[];
  /**
   * Quanto o cliente entregou, quando pagou em dinheiro. `null` = nao se
   * aplica (cartao, pix) ou nao foi informado — que e diferente de zero.
   */
  recebido: Prisma.Decimal | null;
  observacao: string | null;
  /**
   * O nome que a cozinha chama quando o lanche fica pronto. `null` = nao
   * informado, que e o normal numa venda de balcao com fila.
   */
  cliente: string | null;
};

export type Leitura =
  | { ok: true; venda: VendaLida }
  | { ok: false; erro: string };

/** Teto de linhas por venda. Nenhuma comanda de balcao chega perto. */
export const MAX_ITENS = 100;

const ZERO = new Prisma.Decimal(0);

function lerId(bruto: unknown): number | null {
  if (bruto === null || bruto === undefined) return null;
  if (typeof bruto === "string" && bruto.trim() === "") return null;
  const n = Number(bruto);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function lerTexto(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const texto = bruto.trim();
  return texto === "" ? null : texto;
}

/** Teto do nome do cliente: cabe na nota e nao vira um texto escondido. */
export const MAX_NOME_DO_CLIENTE = 40;

/**
 * O nome do cliente, do jeito que ele vai sair impresso.
 *
 * Espacos repetidos viram um so (o dedo no tablet repete espaco sem querer)
 * e caracteres de controle sao recusados: eles nao aparecem na tela, mas
 * bagunçam a nota na impressora termica, que os interpreta como comando.
 */
export function lerNomeDoCliente(bruto: unknown): string | null {
  const texto = lerTexto(bruto);
  if (texto === null) return null;
  const limpo = texto.replace(/\s+/g, " ");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(limpo)) return null;
  return limpo.slice(0, MAX_NOME_DO_CLIENTE);
}

/** Decimal a partir do corpo, sem `Number` no resultado. */
export function lerDinheiro(bruto: unknown): Prisma.Decimal | null {
  if (bruto === null || bruto === undefined) return null;
  if (typeof bruto === "number") {
    return Number.isFinite(bruto) ? new Prisma.Decimal(bruto) : null;
  }
  if (typeof bruto !== "string") return null;
  const texto = bruto.trim();
  if (!/^\d+(\.\d+)?$/.test(texto)) return null;
  return new Prisma.Decimal(texto);
}

export function lerVenda(corpo: any): Leitura {
  const formaPagamentoId = lerId(corpo?.formaPagamentoId);
  if (formaPagamentoId === null) {
    return { ok: false, erro: "Escolha a forma de pagamento." };
  }

  const brutos = corpo?.itens;
  if (!Array.isArray(brutos) || brutos.length === 0) {
    return { ok: false, erro: "A venda precisa de pelo menos um item." };
  }
  if (brutos.length > MAX_ITENS) {
    return { ok: false, erro: `Uma venda aceita no maximo ${MAX_ITENS} itens.` };
  }

  const itens: ItemDeBalcao[] = [];
  for (const [indice, bruto] of brutos.entries()) {
    const posicao = `item ${indice + 1}`;

    const productId = lerId(bruto?.productId);
    if (productId === null) {
      return { ok: false, erro: `Produto invalido no ${posicao}.` };
    }

    const quantidade = Number(bruto?.quantidade);
    // Inteiro e positivo: a quantidade alimenta a baixa de estoque sem sinal
    // proprio, e um negativo viraria ENTRADA a partir de uma venda.
    if (!Number.isInteger(quantidade) || quantidade <= 0) {
      return { ok: false, erro: `Quantidade deve ser maior que zero no ${posicao}.` };
    }

    const idsBrutos = bruto?.complementIds;
    if (idsBrutos !== undefined && !Array.isArray(idsBrutos)) {
      return { ok: false, erro: `Opcoes invalidas no ${posicao}.` };
    }
    const complementIds: number[] = [];
    for (const idBruto of idsBrutos ?? []) {
      const id = lerId(idBruto);
      if (id === null) {
        return { ok: false, erro: `Ha opcao invalida no ${posicao}.` };
      }
      complementIds.push(id);
    }

    itens.push({ productId, quantidade, complementIds });
  }

  const recebidoBruto = corpo?.recebido;
  const recebido =
    recebidoBruto === undefined || recebidoBruto === null || recebidoBruto === ""
      ? null
      : lerDinheiro(recebidoBruto);
  if (
    recebido === null &&
    recebidoBruto !== undefined &&
    recebidoBruto !== null &&
    recebidoBruto !== ""
  ) {
    return { ok: false, erro: "O valor recebido esta ilegivel." };
  }

  return {
    ok: true,
    venda: {
      formaPagamentoId,
      itens,
      recebido,
      observacao: lerTexto(corpo?.observacao),
      cliente: lerNomeDoCliente(corpo?.cliente),
    },
  };
}

/** A soma das linhas, em centavos exatos. */
export function totalDaVenda(
  linhas: { precoUnitario: Prisma.Decimal; quantidade: number }[]
): Prisma.Decimal {
  return linhas
    .reduce((soma, l) => soma.add(l.precoUnitario.mul(l.quantidade)), ZERO)
    .toDecimalPlaces(2);
}

/**
 * O troco. `null` quando nao houve dinheiro entregue — e isso nao e zero:
 * zero afirma que o cliente pagou o valor exato.
 */
export function trocoDe(
  recebido: Prisma.Decimal | null,
  total: Prisma.Decimal
): Prisma.Decimal | null {
  if (recebido === null) return null;
  return recebido.sub(total).toDecimalPlaces(2);
}

/**
 * O que impede de fechar a venda do lado do dinheiro.
 *
 * RECEBER MENOS QUE O TOTAL E RECUSADO. Uma venda registrada com R$ 20 para
 * um total de R$ 38,90 nao e um pagamento parcial — e um erro de digitacao
 * que entraria no caixa como receita cheia e no bolso como prejuizo, sem
 * nada denunciando.
 */
export function conferirRecebido(
  recebido: Prisma.Decimal | null,
  total: Prisma.Decimal
): { ok: true } | { ok: false; erro: string } {
  if (recebido === null) return { ok: true };
  if (recebido.lessThan(total)) {
    return {
      ok: false,
      erro: "O valor recebido e menor que o total da venda.",
    };
  }
  return { ok: true };
}
