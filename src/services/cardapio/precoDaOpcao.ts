/**
 * Quanto custa uma opcao DENTRO de um grupo de complementos.
 *
 * O MESMO PRODUTO TEM DOIS PRECOS, E OS DOIS SAO VERDADE.
 *
 * Uma lata de Coca custa R$ 8,00 na aba Bebidas. A mesma lata, escolhida
 * dentro de um combo, ja esta paga no preco do combo e precisa somar zero —
 * senao o cliente paga a bebida duas vezes. Nao sao dois produtos: e um
 * produto num contexto diferente, e por isso o preco mora na LIGACAO
 * (`Complement`) e nao no produto.
 *
 * NULO NAO E ZERO, e a distincao e o coracao disto.
 *
 *   null  "nao definido aqui" -> vale o preco do produto, e ele acompanha
 *         reajuste sozinho. E o comportamento de sempre.
 *   0     "aqui nao se cobra" -> continua zero quando o produto encarecer,
 *         porque foi uma decisao, nao uma ausencia.
 *
 * Tratar os dois como a mesma coisa quebraria nos dois sentidos: um default
 * zero transformaria todo complemento existente em brinde, e um `|| preco`
 * (em vez de `??`) faria o zero DELIBERADO voltar a cobrar o preco cheio na
 * primeira venda — o bug mais caro possivel aqui, porque e silencioso.
 */

export type OpcaoComPreco = {
  /** `null` = herda do produto. Zero e um preco de verdade. */
  precoNoGrupo: number | null;
  product: { preco: number };
};

/**
 * A regra, crua. E o UNICO `??` do assunto no backend inteiro.
 *
 * Existe nesta forma porque nem todo payload nomeia o produto da opcao de
 * "product": o do iFood chama "produto". Em vez de cada chamador escrever o
 * proprio `??` sobre o campo que tem, todos passam os dois numeros aqui.
 */
export function precoDaOpcaoCom(
  precoNoGrupo: number | null,
  precoDoProduto: number
): number {
  // `??` e nao `||`: com `||`, um `precoNoGrupo` de 0 cairia para o preco do
  // produto e a opcao gratuita voltaria a ser cobrada.
  return precoNoGrupo ?? precoDoProduto;
}

export function precoDaOpcao(opcao: OpcaoComPreco): number {
  return precoDaOpcaoCom(opcao.precoNoGrupo, opcao.product.preco);
}

/** A soma das opcoes escolhidas, que e o que entra no preco do item. */
export function somaDasOpcoes(opcoes: OpcaoComPreco[]): number {
  return opcoes.reduce((total, o) => total + precoDaOpcao(o), 0);
}

/**
 * O preco foi sobrescrito neste grupo?
 *
 * Serve a tela, nao a conta: o painel mostra "herda R$ 8,00" ou "R$ 0,00
 * neste grupo", e sem este teste as duas situacoes apareceriam iguais
 * sempre que o produto tambem custasse o mesmo valor.
 */
export function temPrecoProprio(opcao: { precoNoGrupo: number | null }): boolean {
  return opcao.precoNoGrupo !== null;
}

/**
 * Le o preco vindo do corpo de uma requisicao.
 *
 * Tres respostas, nao duas: um valor, "limpar" (voltar a herdar) e "invalido".
 * String vazia e `null` significam limpar — e o campo do formulario, quando
 * apagado, manda exatamente isso.
 */
export function lerPrecoNoGrupo(
  bruto: unknown
): { ok: true; valor: number | null } | { ok: false } {
  if (bruto === undefined || bruto === null || bruto === "") {
    return { ok: true, valor: null };
  }
  const texto = String(bruto).trim().replace(",", ".");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(texto)) return { ok: false };
  const n = Number(texto);
  return Number.isFinite(n) && n >= 0 ? { ok: true, valor: n } : { ok: false };
}
