import { Prisma } from "@prisma/client";

/**
 * O resultado do periodo: quanto sobrou de verdade.
 *
 * E uma DRE enxuta, na ordem em que o dinheiro some:
 *
 *   Receita de vendas
 *   (-) Deducoes ............ comissao do canal, taxa da maquininha
 *   = Receita liquida
 *   (-) CMV ................. o que os produtos vendidos custaram
 *   = Lucro bruto
 *   (+) Outras receitas
 *   (-) Despesas fixas ...... aluguel, folha, luz, gas
 *   (-) Despesas variaveis
 *   = Lucro antes do pro-labore   <- quanto a loja comporta te pagar
 *   (-) Pro-labore .......... o que o dono tira para viver
 *   = Lucro liquido          <- a margem geral sai daqui
 *
 * PRO-LABORE NAO E LUCRO, E E A SEGUNDA LINHA QUE MAIS SE ERRA.
 *
 * O dono que tira R$ 5.000 da gaveta todo mes e nao lanca ve uma DRE que
 * anuncia R$ 5.000 de lucro que ja foi embora — e reinveste um dinheiro que
 * nao existe. Mas enterrar o pro-labore dentro de "despesas fixas" troca um
 * erro por outro: ai nao da mais para saber se a loja vai mal ou se o dono
 * esta tirando demais, porque os dois casos mostram o mesmo lucro pequeno.
 *
 * Por isso a linha fica SOZINHA, entre dois lucros. O de cima diz quanto a
 * loja comporta pagar ao dono; o de baixo, o que sobra para a loja depois
 * disso. O de cima e um teto: tirar mais do que ele e consumir a loja.
 *
 * COMPRA DE INSUMO NAO E DESPESA, E ESTA E A LINHA QUE MAIS SE ERRA.
 *
 * Comprar 40 kg de carne nao empobrece a loja: troca dinheiro por estoque. O
 * custo acontece quando o hamburguer e VENDIDO, e ai ele ja esta no CMV.
 * Somar as compras como despesa contaria o mesmo dinheiro duas vezes e faria
 * todo mes de reposicao parecer prejuizo — e todo mes de consumo de
 * estoque parado parecer lucro. O caixa (que e outra pergunta) continua
 * mostrando a compra no dia em que ela saiu.
 *
 * REGIME: COMPETENCIA, E NAO CAIXA.
 *
 * A venda de marco pertence a marco mesmo que o cartao so pague em abril. E
 * o oposto do Fluxo de Caixa, de proposito: um responde "quanto a loja
 * ganhou", o outro "quanto a loja tem". As duas perguntas sao legitimas e as
 * respostas sao diferentes — por isso sao duas telas e nao uma.
 */

const ZERO = new Prisma.Decimal(0);
const CEM = new Prisma.Decimal(100);

/** Onde o custo de um item vendido foi encontrado. */
export type OrigemDoCusto = "ESTOQUE" | "FICHA";

export type ItemVendido = {
  orderId: number;
  nome: string;
  quantidade: number;
  /** `null` = nao se sabe quanto este item custou. NAO e zero. */
  custoTotal: Prisma.Decimal | null;
  /**
   * O custo conhecido e um PISO: a receita tem insumo sem preco.
   *
   * E diferente de `custoTotal: null`. Aqui se sabe uma PARTE do custo, e a
   * parte que falta so pode aumenta-lo — logo a margem calculada so pode
   * diminuir. Sem este campo a DRE anunciaria 81,9% de margem com a mesma
   * confianca de uma margem apurada por inteiro.
   */
  custoIncompleto: boolean;
  origemDoCusto: OrigemDoCusto | null;
};

export type VendaDoPeriodo = {
  orderId: number;
  bruto: Prisma.Decimal;
  taxa: Prisma.Decimal;
};

export type EntradaDeResultado = {
  vendas: VendaDoPeriodo[];
  itens: ItemVendido[];
  outrasReceitas: Prisma.Decimal;
  despesasFixas: Prisma.Decimal;
  despesasVariaveis: Prisma.Decimal;
  /**
   * O que o dono tirou para viver, ja SEPARADO das despesas acima.
   *
   * Quem separa e `carregarResultado`, pelas categorias marcadas como
   * pro-labore. Zero aqui significa "nao tirou nada" OU "ninguem marcou
   * ainda qual categoria e o pro-labore" — e por isso a tela precisa
   * perguntar, e nao anunciar lucro como se o dono trabalhasse de graca.
   */
  proLabore: Prisma.Decimal;
  /** Informativo, NAO entra na conta. Ver o comentario do topo. */
  comprasDeInsumo: Prisma.Decimal;
};

export type Resultado = {
  receitaDeVendas: string;
  deducoes: string;
  receitaLiquida: string;
  outrasReceitas: string;

  /** `null` quando NENHUM item vendido tem custo conhecido. */
  cmv: string | null;
  /**
   * O CMV como fatia do FATURAMENTO, que e como o setor fala dele.
   *
   * Sobre a receita BRUTA, e nao a liquida, de proposito: "meu CMV ta em
   * 32%" so quer dizer alguma coisa contra os 28-35% que o mercado usa como
   * referencia, e essa referencia e sobre o faturamento. Dividir pela
   * receita liquida daria um numero maior, incomparavel, e a loja pareceria
   * pior do que e sem ninguem conseguir dizer por que.
   */
  cmvPercentual: string | null;
  /** `false` = algum item vendido nao tem custo conhecido NENHUM. */
  cmvCompleto: boolean;
  /** `true` = os custos conhecidos sao PISOS: o lucro acima e um teto. */
  cmvEhPiso: boolean;
  itensVendidos: number;
  itensComCusto: number;
  origemDoCusto: OrigemDoCusto | "MISTO" | null;

  lucroBruto: string | null;
  margemBruta: string | null;

  despesasFixas: string;
  despesasVariaveis: string;
  /** Ja fora de `despesasFixas` e `despesasVariaveis`, mas dentro do total. */
  proLabore: string;
  /** Quanto do faturamento o dono levou. Mesma base do `cmvPercentual`. */
  proLaborePercentual: string | null;
  totalDespesas: string;

  /** O teto do pro-labore: o que a loja comporta pagar ao dono no periodo. */
  lucroAntesDoProLabore: string | null;
  margemAntesDoProLabore: string | null;

  lucroLiquido: string | null;
  /** A "margem geral": quanto de cada real vendido virou lucro. */
  margemLiquida: string | null;

  comprasDeInsumo: string;
  pedidos: number;
  ticketMedio: string | null;
};

function soma(valores: Prisma.Decimal[]): Prisma.Decimal {
  return valores.reduce((a, v) => a.add(v), ZERO);
}

function origemDoConjunto(
  origens: OrigemDoCusto[]
): OrigemDoCusto | "MISTO" | null {
  if (origens.length === 0) return null;
  const temEstoque = origens.includes("ESTOQUE");
  const temFicha = origens.includes("FICHA");
  if (temEstoque && temFicha) return "MISTO";
  return temEstoque ? "ESTOQUE" : "FICHA";
}

export function montarResultado(dados: EntradaDeResultado): Resultado {
  const receitaDeVendas = soma(dados.vendas.map((v) => v.bruto));
  const deducoes = soma(dados.vendas.map((v) => v.taxa));
  const receitaLiquida = receitaDeVendas.sub(deducoes);

  const comCusto = dados.itens.filter((i) => i.custoTotal !== null);

  /**
   * NAO VENDER NADA CUSTA ZERO, E ISSO E FATO.
   *
   * A distincao que esta linha guarda: um periodo SEM ITEM VENDIDO tem CMV
   * zero de verdade — nao ha produto, nao ha custo. Ja um periodo com itens
   * vendidos dos quais nao se sabe o custo tem CMV DESCONHECIDO.
   *
   * Sem a diferenca, um mes parado (sem venda, com aluguel) devolveria lucro
   * "indisponivel" e esconderia o prejuizo real do aluguel — exatamente o
   * mes em que o lojista mais precisa ver o numero.
   */
  const cmv =
    dados.itens.length === 0
      ? ZERO
      : comCusto.length > 0
        ? soma(comCusto.map((i) => i.custoTotal!))
        : null;
  const cmvCompleto = comCusto.length === dados.itens.length;

  // Lucro bruto so existe se houver CMV. Sem nenhum custo conhecido, o
  // "lucro" seria a receita inteira — o erro que todo o sistema evita.
  const lucroBruto = cmv === null ? null : receitaLiquida.sub(cmv);

  /**
   * O pro-labore entra no TOTAL de despesas, mesmo saindo da sua linha.
   *
   * Ele e despesa: a separacao e de leitura, nao de natureza. Tira-lo do
   * total faria "despesas fixas + variaveis" deixar de bater com "total de
   * despesas" na tela, e a primeira coisa que alguem faz ao desconfiar de um
   * relatorio e somar as linhas a mao.
   */
  const totalDespesas = dados.despesasFixas
    .add(dados.despesasVariaveis)
    .add(dados.proLabore);

  const lucroAntesDoProLabore =
    lucroBruto === null
      ? null
      : lucroBruto
          .add(dados.outrasReceitas)
          .sub(dados.despesasFixas)
          .sub(dados.despesasVariaveis);

  const lucroLiquido =
    lucroAntesDoProLabore === null
      ? null
      : lucroAntesDoProLabore.sub(dados.proLabore);

  const receitaTotal = receitaDeVendas.add(dados.outrasReceitas);

  const percentual = (valor: Prisma.Decimal | null) =>
    valor === null || receitaTotal.lessThanOrEqualTo(0)
      ? null
      : valor.div(receitaTotal).mul(CEM).toFixed(1);

  /**
   * Custo e retirada se medem contra a VENDA, nao contra a venda mais o que
   * entrou de outro lugar. Um aluguel de ponto recebido no mes nao barateia
   * a carne, e somar essa entrada no divisor faria o CMV parecer menor
   * exatamente no mes em que ela aparece.
   */
  const sobreFaturamento = (valor: Prisma.Decimal | null) =>
    valor === null || receitaDeVendas.lessThanOrEqualTo(0)
      ? null
      : valor.div(receitaDeVendas).mul(CEM).toFixed(1);

  return {
    receitaDeVendas: receitaDeVendas.toFixed(2),
    deducoes: deducoes.toFixed(2),
    receitaLiquida: receitaLiquida.toFixed(2),
    outrasReceitas: dados.outrasReceitas.toFixed(2),

    cmv: cmv ? cmv.toFixed(2) : null,
    cmvPercentual: sobreFaturamento(cmv),
    cmvCompleto,
    cmvEhPiso: comCusto.some((i) => i.custoIncompleto),
    itensVendidos: dados.itens.length,
    itensComCusto: comCusto.length,
    origemDoCusto: origemDoConjunto(
      comCusto.map((i) => i.origemDoCusto).filter((o): o is OrigemDoCusto => o !== null)
    ),

    lucroBruto: lucroBruto ? lucroBruto.toFixed(2) : null,
    margemBruta: percentual(lucroBruto),

    despesasFixas: dados.despesasFixas.toFixed(2),
    despesasVariaveis: dados.despesasVariaveis.toFixed(2),
    proLabore: dados.proLabore.toFixed(2),
    proLaborePercentual: sobreFaturamento(dados.proLabore),
    totalDespesas: totalDespesas.toFixed(2),

    lucroAntesDoProLabore: lucroAntesDoProLabore
      ? lucroAntesDoProLabore.toFixed(2)
      : null,
    margemAntesDoProLabore: percentual(lucroAntesDoProLabore),

    lucroLiquido: lucroLiquido ? lucroLiquido.toFixed(2) : null,
    margemLiquida: percentual(lucroLiquido),

    comprasDeInsumo: dados.comprasDeInsumo.toFixed(2),
    pedidos: dados.vendas.length,
    ticketMedio:
      dados.vendas.length > 0
        ? receitaDeVendas.div(dados.vendas.length).toFixed(2)
        : null,
  };
}
