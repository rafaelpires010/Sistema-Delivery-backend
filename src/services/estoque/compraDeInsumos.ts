import { Prisma } from "@prisma/client";
import { ehDiaValido, hoje, type DiaISO } from "../financeiro/periodo";

/**
 * A nota de compra antes de tocar o banco: ler, conferir e fazer as contas.
 *
 * TUDO AQUI É PURO. O controller cuida de tenant, transação e razão; esta
 * camada só responde "este corpo é uma compra válida?" e "quanto deu?".
 * Separar é o que permite testar as dezenas de formas de um corpo chegar
 * errado sem subir um banco a cada uma.
 *
 * O QUE SE DIGITA É O QUE ESTÁ NA NOTA
 *
 * A nota diz "3 fardos de refrigerante, R$ 60,00". Não diz "R$ 0,0555 por
 * mililitro". Por isso o campo é o TOTAL PAGO na linha, e o custo por
 * unidade base é derivado — nunca o contrário. Pedir o custo unitário
 * obrigaria a pessoa a dividir de cabeça para alimentar um sistema que
 * sabe dividir.
 */

/** Uma linha da nota, já conferida. */
export type LinhaDaCompra = {
  insumoId: number;
  /** Quantas embalagens — "3 fardos", não "36 latas". */
  quantidade: Prisma.Decimal;
  /** Quanto vem em cada embalagem, na unidade base do insumo. */
  fatorConversao: Prisma.Decimal;
  /** Quanto se pagou nesta linha, em reais. */
  custoTotal: Prisma.Decimal;
  validade: DiaISO | null;
};

export type CompraLida = {
  data: DiaISO;
  fornecedorId: number | null;
  observacao: string | null;
  /** O total escrito na nota, quando informado para conferência. */
  totalInformado: Prisma.Decimal | null;
  itens: LinhaDaCompra[];
};

export type Leitura =
  | { ok: true; compra: CompraLida }
  | { ok: false; erro: string };

const ZERO = new Prisma.Decimal(0);

/** Teto de linhas por nota — ver o porque em `lerCompra`. */
export const MAX_ITENS = 200;

/**
 * Decimal a partir do que chegou no corpo, sem `Number` no caminho.
 *
 * Aceita número e string porque JSON entrega os dois; recusa vazio, texto e
 * NaN. `null` de volta significa "não dá para ler", que é diferente de zero.
 */
export function lerDecimal(bruto: unknown): Prisma.Decimal | null {
  if (bruto === null || bruto === undefined) return null;
  if (typeof bruto === "number") {
    if (!Number.isFinite(bruto)) return null;
    return new Prisma.Decimal(bruto);
  }
  if (typeof bruto !== "string") return null;
  const texto = bruto.trim();
  // Só dígitos, um ponto e um sinal: "1.2.3" e "12px" chegam como string e
  // o construtor do Decimal explodiria em vez de recusar.
  if (!/^-?\d+(\.\d+)?$/.test(texto)) return null;
  return new Prisma.Decimal(texto);
}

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

/**
 * QUANTO ENTROU NO ESTOQUE, na unidade base.
 *
 * Três fardos de doze latas de 350 ml entram como 12.600 ml, não como 3. O
 * estoque só fecha na unidade base; a embalagem é a linguagem da compra.
 */
export function quantidadeEmUnidadeBase(linha: {
  quantidade: Prisma.Decimal;
  fatorConversao: Prisma.Decimal;
}): Prisma.Decimal {
  return linha.quantidade.mul(linha.fatorConversao);
}

/**
 * QUANTO CUSTOU CADA UNIDADE BASE: o total pago dividido pelo que entrou.
 *
 * Arredondado em seis casas, que é a escala da coluna. A multiplicação de
 * volta pode não devolver o centavo exato (R$ 10,00 por 3 unidades dá
 * 3,333333 e volta 9,999999), e é por isso que `custoTotal` é gravado
 * separado em vez de ser recalculado na leitura: o que se pagou é fato, o
 * custo por grama é conta.
 */
export function custoUnitarioDaLinha(linha: {
  quantidade: Prisma.Decimal;
  fatorConversao: Prisma.Decimal;
  custoTotal: Prisma.Decimal;
}): Prisma.Decimal {
  const base = quantidadeEmUnidadeBase(linha);
  if (base.lessThanOrEqualTo(0)) return ZERO;
  return linha.custoTotal.div(base).toDecimalPlaces(6);
}

/** A soma do que foi pago nas linhas. */
export function totalDaCompra(
  itens: { custoTotal: Prisma.Decimal }[],
): Prisma.Decimal {
  return itens
    .reduce((soma, i) => soma.add(i.custoTotal), ZERO)
    .toDecimalPlaces(2);
}

/**
 * Quanto a soma das linhas difere do total escrito na nota.
 *
 * `null` quando não houve conferência — e isso é diferente de zero, que
 * afirma que bateu. Positivo = a nota cobra mais do que as linhas somam.
 */
export function diferencaDoTotal(
  totalInformado: Prisma.Decimal | null,
  itens: { custoTotal: Prisma.Decimal }[],
): Prisma.Decimal | null {
  if (totalInformado === null) return null;
  return totalInformado.sub(totalDaCompra(itens));
}

/**
 * O CUSTO QUE O CADASTRO APRENDE desta compra, por insumo.
 *
 * Um insumo cadastrado sem preco nao tem custo nenhum ate a primeira compra:
 * ele some do custo do produto, da precificacao e do valor em estoque, e a
 * unica pista disso e um traco numa tabela. A primeira nota resolve isso
 * sozinha — o preco estava ali, so nao estava sendo guardado.
 *
 * MEDIA PONDERADA, e nao a ultima linha: duas linhas do mesmo insumo na
 * mesma nota (dois precos, dois lotes) tem uma resposta certa, que e quanto
 * custou em media o que entrou.
 *
 * CUSTO ZERO NAO ENTRA. Brinde e bonificacao sao linha valida de nota — o
 * produto entrou no estoque e custou zero mesmo —, mas gravar zero no
 * cadastro afirmaria que o insumo SAI DE GRACA, e dai em diante o custo de
 * todo produto que o usa sairia menor do que e.
 */
export function custoAprendidoPorInsumo(
  itens: LinhaDaCompra[],
): Map<number, Prisma.Decimal> {
  const pago = new Map<number, Prisma.Decimal>();
  const base = new Map<number, Prisma.Decimal>();

  for (const linha of itens) {
    pago.set(
      linha.insumoId,
      (pago.get(linha.insumoId) ?? ZERO).add(linha.custoTotal),
    );
    base.set(
      linha.insumoId,
      (base.get(linha.insumoId) ?? ZERO).add(quantidadeEmUnidadeBase(linha)),
    );
  }

  const custos = new Map<number, Prisma.Decimal>();
  for (const [insumoId, total] of pago) {
    const quantidade = base.get(insumoId)!;
    if (quantidade.lessThanOrEqualTo(0)) continue;
    const custo = total.div(quantidade).toDecimalPlaces(6);
    if (custo.greaterThan(0)) custos.set(insumoId, custo);
  }
  return custos;
}

/**
 * Lê e confere o corpo inteiro.
 *
 * RECUSA A COMPRA INTEIRA AO PRIMEIRO PROBLEMA, com a linha nomeada. Salvar
 * o que deu certo e descartar o resto deixaria o estoque com seis dos sete
 * itens e ninguém saberia qual faltou — e a nota de papel continuaria
 * dizendo sete. Uma nota é um fato indivisível.
 */
export function lerCompra(corpo: any, agora: Date = new Date()): Leitura {
  const data = lerTexto(corpo?.data);
  if (!data || !ehDiaValido(data)) {
    return { ok: false, erro: "Informe a data da compra no formato AAAA-MM-DD." };
  }
  // Compra no futuro não aconteceu. O limite é o dia da LOJA, não o do
  // servidor: às 22h de São Paulo o UTC já virou, e sem isto a compra de
  // hoje seria recusada como futura.
  if (data > hoje(agora)) {
    return { ok: false, erro: "A data da compra não pode estar no futuro." };
  }

  const brutos = corpo?.itens;
  if (!Array.isArray(brutos) || brutos.length === 0) {
    return { ok: false, erro: "A compra precisa de pelo menos um item." };
  }
  // Teto: cada linha trava os lotes do insumo ate o fim da transacao, e uma
  // lista absurda seguraria o estoque inteiro enquanto grava. Nenhuma nota
  // de verdade chega perto disto.
  if (brutos.length > MAX_ITENS) {
    return {
      ok: false,
      erro: `Uma compra aceita no maximo ${MAX_ITENS} itens.`,
    };
  }

  const itens: LinhaDaCompra[] = [];
  for (const [indice, bruto] of brutos.entries()) {
    const posicao = `item ${indice + 1}`;

    const insumoId = lerId(bruto?.insumoId);
    if (insumoId === null) {
      return { ok: false, erro: `Insumo inválido no ${posicao}.` };
    }

    const quantidade = lerDecimal(bruto?.quantidade);
    if (!quantidade || quantidade.lessThanOrEqualTo(0)) {
      return { ok: false, erro: `Quantidade deve ser maior que zero no ${posicao}.` };
    }

    // Ausente vira 1 — "comprei na unidade base" é o caso de quem não usa
    // embalagem. Zero e negativo não são ausência: são erro.
    const fatorBruto = bruto?.fatorConversao;
    const fatorConversao =
      fatorBruto === undefined || fatorBruto === null || fatorBruto === ""
        ? new Prisma.Decimal(1)
        : lerDecimal(fatorBruto);
    if (!fatorConversao || fatorConversao.lessThanOrEqualTo(0)) {
      return {
        ok: false,
        erro: `O quanto vem na embalagem deve ser maior que zero no ${posicao}.`,
      };
    }

    const custoTotal = lerDecimal(bruto?.custoTotal);
    // Zero é aceito de propósito: brinde e bonificação existem, entram no
    // estoque e custaram zero de verdade. Negativo seria devolução, que é
    // outro fato e não entra por aqui.
    if (!custoTotal || custoTotal.lessThan(0)) {
      return { ok: false, erro: `Valor pago inválido no ${posicao}.` };
    }

    const validade = lerTexto(bruto?.validade);
    if (validade !== null && !ehDiaValido(validade)) {
      return { ok: false, erro: `Validade inválida no ${posicao}.` };
    }

    itens.push({
      insumoId,
      quantidade,
      fatorConversao,
      custoTotal: custoTotal.toDecimalPlaces(2),
      validade,
    });
  }

  const fornecedorBruto = corpo?.fornecedorId;
  const fornecedorId =
    fornecedorBruto === undefined ||
    fornecedorBruto === null ||
    fornecedorBruto === ""
      ? null
      : lerId(fornecedorBruto);
  if (fornecedorId === null && fornecedorBruto !== undefined &&
      fornecedorBruto !== null && fornecedorBruto !== "") {
    return { ok: false, erro: "Fornecedor inválido." };
  }

  const totalBruto = corpo?.totalInformado;
  const totalInformado =
    totalBruto === undefined || totalBruto === null || totalBruto === ""
      ? null
      : lerDecimal(totalBruto);
  if (totalInformado !== null && totalInformado.lessThan(0)) {
    return { ok: false, erro: "Total da nota inválido." };
  }
  if (totalBruto !== undefined && totalBruto !== null && totalBruto !== "" &&
      totalInformado === null) {
    return { ok: false, erro: "Total da nota inválido." };
  }

  return {
    ok: true,
    compra: {
      data,
      fornecedorId,
      observacao: lerTexto(corpo?.observacao),
      totalInformado:
        totalInformado === null ? null : totalInformado.toDecimalPlaces(2),
      itens,
    },
  };
}
