import { Prisma } from "@prisma/client";
import {
  diasNoMes,
  mesesEntre,
  primeiroDoMes,
  ultimoDoMes,
  type DiaISO,
} from "./periodo";

/**
 * De um molde de despesa fixa para as contas de cada mês.
 *
 * As ocorrências NÃO existem no banco. Este arquivo é o que as faz existir
 * para quem pergunta por um período — e é por isso que "aluguel, R$ 2.500,
 * todo dia 5" é UMA linha cadastrada e não doze linhas que alguém teria de
 * criar todo ano.
 *
 * A ocorrência vira linha (um `Lancamento`) só quando é paga ou editada.
 * Até lá ela é calculada, e mudar o valor do molde corrige o futuro inteiro
 * de uma vez, sem varrer nada.
 */

export type MoldeDeDespesa = {
  id: number;
  nome: string;
  valor: Prisma.Decimal;
  /** Dia do mês, 1 a 31. */
  diaVencimento: number;
  inicio: DiaISO;
  fim: DiaISO | null;
  ativo: boolean;
  categoriaId: number | null;
};

export type OcorrenciaDeDespesa = {
  despesaFixaId: number;
  nome: string;
  valor: Prisma.Decimal;
  /** Sempre dia 1: identifica o MÊS a que a ocorrência pertence. */
  competencia: DiaISO;
  vencimento: DiaISO;
  categoriaId: number | null;
};

/**
 * Quando a conta de um mês vence.
 *
 * "Todo dia 31" em fevereiro não é 3 de março: é o último dia de fevereiro.
 * Empurrar para o mês seguinte faria uma despesa mensal pular um mês e
 * dobrar no outro — e deixaria fevereiro sem aluguel na projeção.
 */
export function vencimentoNoMes(competencia: DiaISO, diaVencimento: number): DiaISO {
  const ultimo = diasNoMes(competencia);
  const dia = Math.min(Math.max(diaVencimento, 1), ultimo);
  return `${competencia.slice(0, 7)}-${String(dia).padStart(2, "0")}`;
}

/** O molde está em vigor em algum momento deste mês? */
function vigenteNoMes(molde: MoldeDeDespesa, competencia: DiaISO): boolean {
  if (!molde.ativo) return false;
  const fimDoMes = ultimoDoMes(competencia);
  // Começou depois do mês acabar, ou acabou antes do mês começar.
  if (molde.inicio > fimDoMes) return false;
  if (molde.fim !== null && molde.fim < competencia) return false;
  return true;
}

/**
 * Todas as ocorrências que VENCEM dentro do intervalo.
 *
 * O filtro é pela data de vencimento, e não pelo mês: perguntar pelos
 * próximos 15 dias tem de devolver só o que vence neles, mesmo que o mês
 * inteiro esteja na conta.
 */
export function ocorrenciasNoIntervalo(
  moldes: MoldeDeDespesa[],
  de: DiaISO,
  ate: DiaISO
): OcorrenciaDeDespesa[] {
  if (de > ate) return [];

  const resultado: OcorrenciaDeDespesa[] = [];

  for (const competencia of mesesEntre(de, ate)) {
    for (const molde of moldes) {
      if (!vigenteNoMes(molde, competencia)) continue;

      const vencimento = vencimentoNoMes(competencia, molde.diaVencimento);

      // O mês pode estar no intervalo sem que o VENCIMENTO esteja: período
      // de 1 a 10 de março não deve trazer o aluguel que vence dia 25.
      if (vencimento < de || vencimento > ate) continue;

      // Vencimento antes do início (ou depois do fim) dentro do mesmo mês:
      // despesa que começa dia 20 não deve uma conta que venceu dia 5.
      if (vencimento < molde.inicio) continue;
      if (molde.fim !== null && vencimento > molde.fim) continue;

      resultado.push({
        despesaFixaId: molde.id,
        nome: molde.nome,
        valor: molde.valor,
        competencia: primeiroDoMes(competencia),
        vencimento,
        categoriaId: molde.categoriaId,
      });
    }
  }

  return resultado.sort(
    (a, b) =>
      a.vencimento.localeCompare(b.vencimento) ||
      a.nome.localeCompare(b.nome, "pt-BR")
  );
}

/**
 * Tira da lista virtual o que já virou linha no banco.
 *
 * Sem isto a conta paga apareceria DUAS vezes: uma como `Lancamento` real e
 * outra como ocorrência calculada do mesmo molde no mesmo mês — e o total
 * do mês sairia com o aluguel em dobro.
 */
export function semAsMaterializadas(
  ocorrencias: OcorrenciaDeDespesa[],
  jaGravadas: { despesaFixaId: number | null; competencia: DiaISO | null }[]
): OcorrenciaDeDespesa[] {
  const chaves = new Set(
    jaGravadas
      .filter((l) => l.despesaFixaId !== null && l.competencia !== null)
      .map((l) => `${l.despesaFixaId}:${l.competencia}`)
  );
  return ocorrencias.filter(
    (o) => !chaves.has(`${o.despesaFixaId}:${o.competencia}`)
  );
}
