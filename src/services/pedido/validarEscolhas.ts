/**
 * Valida, no servidor, as escolhas de complementos de um pedido.
 *
 * Antes disto, `min_escolha`, `max_escolha` e `max_por_opcao` existiam so na
 * tela do painel: o backend aceitava o que o navegador mandasse. Um grupo
 * "escolha 2, ate 2 da mesma" deixou o cliente levar 4 unidades.
 *
 * REGRA DE CONTAGEM (decisao do lojista, 2026-12-04): `min_escolha` e
 * `max_escolha` contam UNIDADES SOMADAS, nao opcoes distintas. "Max 2 com ate
 * 2 da mesma" significa dois itens no total, e os dois podem ser iguais. O
 * `schema.prisma` documentava antes "opcoes diferentes"; foi essa leitura, que
 * o painel contradizia, que transformou 2 em 4. `max_por_opcao` continua sendo
 * o sub-limite de unidades de UMA mesma opcao.
 *
 * O QUE `null` SIGNIFICA (as colunas sao anulaveis):
 *  - `min_escolha` nulo, negativo ou nao inteiro = 0, nada e obrigatorio.
 *  - `max_escolha` nulo, <= 0 ou nao inteiro = sem teto ("nao configurado").
 *                           Um 0 nunca e regra que o lojista definiu: nao ha
 *                           tela para "o grupo existe mas ninguem leva nada",
 *                           e as duas rotas de escrita (create e update) deixam
 *                           gravar 0 ou negativo. Lido literalmente, recusaria
 *                           todo pedido do produto (negativo: ate os que nem
 *                           tocam o grupo) por um inteiro que nenhuma tela
 *                           mostra e que nao da para desfazer pelo app. Sem
 *                           teto e o que o servidor sempre fez, entao nao
 *                           regride nada. Mesma decisao de montarPayloadItem,
 *                           que nao deixa max 0 chegar ao iFood.
 *  - `max_por_opcao` nulo, <= 1 ou nao inteiro = 1, sem repeticao (igual ao
 *                           schema). NAO e "sem teto": ver comentario no uso.
 *
 * Entradas ruins viram violacao, nunca excecao: opcao fora de qualquer grupo,
 * opcao inativa, quantidade zero, negativa ou nao inteira. Entradas repetidas
 * do mesmo id sao somadas, para que partir 3 unidades em duas linhas nao
 * escape do limite por opcao. Escolhas invalidas nao entram nas somas e, no
 * grupo delas, o minimo nao e cobrado: o pedido ja e recusado pela violacao da
 * opcao, e "exige no minimo 1; voce escolheu 0" contradiria o que o cliente
 * fez. Uma opcao pertence a um unico grupo; se aparecesse em dois, vale o
 * primeiro.
 *
 * PRINCIPIO: um valor corrompido ou impossivel nunca pode recusar um pedido
 * legitimo, e nunca pode conceder uma permissao que o lojista nao configurou.
 * Por isso cada coluna cai num lugar proprio: maximo invalido = sem teto,
 * limite por opcao invalido = 1, minimo invalido = 0. Tambem vira 0 um minimo
 * maior que um maximo configurado (min 3 / max 2): nao ha pedido que o cumpra,
 * e ninguem o definiu de proposito. Com max nao configurado nao ha conflito e
 * o minimo vale.
 *
 * Funcao pura: sem Prisma, sem `req`.
 */

export type EscolhaDeOpcao = { id: number; quantidade: number };

export type GrupoParaValidar = {
  id: number;
  nome: string;
  titulo: string | null;
  min_escolha: number | null;
  max_escolha: number | null;
  max_por_opcao: number | null;
  items: { id: number; ativo: boolean }[];
};

export type Violacao = { grupo: string; mensagem: string };

/** Nome que o cliente le: `titulo ?? nome`, a mesma regra do cardapio. */
const rotulo = (g: GrupoParaValidar) => g.titulo ?? g.nome;

const unidades = (n: number) => `${n} ${n === 1 ? "unidade" : "unidades"}`;

export function validarEscolhas(
  grupos: GrupoParaValidar[],
  escolhas: EscolhaDeOpcao[]
): Violacao[] {
  const violacoes: Violacao[] = [];

  const grupoDaOpcao = new Map<number, GrupoParaValidar>();
  const ativa = new Map<number, boolean>();
  for (const g of grupos) {
    for (const item of g.items) {
      if (!grupoDaOpcao.has(item.id)) {
        grupoDaOpcao.set(item.id, g);
        ativa.set(item.id, item.ativo);
      }
    }
  }

  // Soma por id (duplicatas) e descarta o que e invalido, avisando uma vez.
  const porOpcao = new Map<number, number>();
  const jaAvisadas = new Set<string>();
  const grupoRecusado = new Set<GrupoParaValidar>();
  const avisar = (grupo: string, mensagem: string) => {
    const chave = `${grupo}|${mensagem}`;
    if (jaAvisadas.has(chave)) return;
    jaAvisadas.add(chave);
    violacoes.push({ grupo, mensagem });
  };

  for (const e of escolhas) {
    const grupo = grupoDaOpcao.get(e.id);
    if (!grupo) {
      avisar("Complementos", `A opção ${e.id} não pertence a este produto.`);
      continue;
    }
    if (!Number.isInteger(e.quantidade) || e.quantidade <= 0) {
      grupoRecusado.add(grupo);
      avisar(
        rotulo(grupo),
        `Quantidade inválida para a opção ${e.id}: informe um número inteiro maior que zero.`
      );
      continue;
    }
    if (!ativa.get(e.id)) {
      grupoRecusado.add(grupo);
      avisar(rotulo(grupo), `A opção ${e.id} não está disponível.`);
      continue;
    }
    porOpcao.set(e.id, (porOpcao.get(e.id) ?? 0) + e.quantidade);
  }

  for (const g of grupos) {
    const nome = rotulo(g);
    const max =
      g.max_escolha !== null && Number.isInteger(g.max_escolha) && g.max_escolha > 0
        ? g.max_escolha
        : null; // null = sem teto
    const minBruto =
      g.min_escolha !== null && Number.isInteger(g.min_escolha) && g.min_escolha > 0
        ? g.min_escolha
        : 0;
    // Minimo acima do maximo configurado nao tem como ser cumprido.
    const min = max !== null && minBruto > max ? 0 : minBruto;
    // Aqui "nao configurado" e 1 (sem repeticao), NAO "sem teto" como em
    // max_escolha: os dois resolvem diferente porque o null de cada coluna
    // significa outra coisa. Nao unificar: um valor corrompido nao pode virar
    // uma permissao que o lojista nunca deu. `repeticao()` do controller ja
    // barra <= 1 nas duas rotas de escrita; isto cobre linhas legadas e e
    // defesa em profundidade, nao um caminho de escrita vivo.
    const porOpcaoMax =
      g.max_por_opcao !== null &&
      Number.isInteger(g.max_por_opcao) &&
      g.max_por_opcao > 1
        ? g.max_por_opcao
        : 1;

    let total = 0;
    for (const item of g.items) {
      const qtd = porOpcao.get(item.id) ?? 0;
      // Guarda defensiva: hoje o limite por opcao nunca e < 1, entao 0 > limite
      // e sempre falso e a linha nao e observavel por teste. Fica para que, se
      // alguem afrouxar a normalizacao acima, uma opcao nao tocada nao seja
      // acusada.
      if (qtd === 0) continue;
      if (grupoDaOpcao.get(item.id) !== g) continue;
      total += qtd;
      if (qtd > porOpcaoMax) {
        avisar(
          nome,
          porOpcaoMax === 1
            ? `"${nome}" não permite repetir a opção ${item.id}.`
            : `"${nome}" permite no máximo ${unidades(porOpcaoMax)} da opção ${item.id}.`
        );
      }
    }

    if (total < min && !grupoRecusado.has(g)) {
      violacoes.push({
        grupo: nome,
        mensagem: `"${nome}" exige no mínimo ${unidades(min)}; você escolheu ${total}.`,
      });
    }
    if (max !== null && total > max) {
      violacoes.push({
        grupo: nome,
        mensagem: `"${nome}" permite no máximo ${unidades(max)}; você escolheu ${total}.`,
      });
    }
  }

  return violacoes;
}
