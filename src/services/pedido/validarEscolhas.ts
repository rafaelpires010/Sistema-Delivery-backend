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
 *  - `min_escolha` nulo   = 0, nada e obrigatorio.
 *  - `max_escolha` nulo   = sem teto (escolha livre; mesma leitura do mapeamento
 *                           iFood). Um 0 explicito NAO e nulo: vale 0 unidades.
 *  - `max_por_opcao` nulo = 1, sem repeticao (igual ao schema).
 *
 * Entradas ruins viram violacao, nunca excecao: opcao fora de qualquer grupo,
 * opcao inativa, quantidade zero, negativa ou nao inteira. Entradas repetidas
 * do mesmo id sao somadas, para que partir 3 unidades em duas linhas nao
 * escape do limite por opcao. Escolhas invalidas nao entram nas somas, para
 * nao gerar uma segunda violacao pelo mesmo erro. Uma opcao pertence a um
 * unico grupo; se aparecesse em dois, vale o primeiro.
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
      avisar(
        rotulo(grupo),
        `Quantidade inválida para a opção ${e.id}: informe um número inteiro maior que zero.`
      );
      continue;
    }
    if (!ativa.get(e.id)) {
      avisar(rotulo(grupo), `A opção ${e.id} não está disponível.`);
      continue;
    }
    porOpcao.set(e.id, (porOpcao.get(e.id) ?? 0) + e.quantidade);
  }

  for (const g of grupos) {
    const nome = rotulo(g);
    const min = g.min_escolha ?? 0;
    const max = g.max_escolha; // null = sem teto
    const porOpcaoMax = g.max_por_opcao ?? 1;

    let total = 0;
    for (const item of g.items) {
      const qtd = porOpcao.get(item.id) ?? 0;
      if (qtd === 0) continue;
      if (grupoDaOpcao.get(item.id) !== g) continue;
      total += qtd;
      if (qtd > porOpcaoMax) {
        violacoes.push({
          grupo: nome,
          mensagem:
            porOpcaoMax === 1
              ? `"${nome}" não permite repetir a mesma opção.`
              : `"${nome}" permite no máximo ${unidades(porOpcaoMax)} da mesma opção.`,
        });
      }
    }

    if (total < min) {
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
