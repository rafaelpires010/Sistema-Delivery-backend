import { Request, Response } from "express";
import { Prisma, type TipoDeLancamento } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  montarFluxo,
  saidasPorCategoria,
} from "../services/financeiro/fluxoDeCaixa";
import { carregarMovimentos } from "../services/financeiro/carregarMovimentos";
import {
  CATEGORIA_AJUSTE,
  diaDaConferencia,
  calcularAjuste,
  observacaoDoAjuste,
} from "../services/financeiro/ajusteDeCaixa";
import { carregarResultado } from "../services/financeiro/carregarResultado";
import { montarResultado } from "../services/financeiro/resultado";
import {
  montarLinhaDePreco,
  percentualDeFixos,
  somaDosPercentuais,
  taxaMediaPonderada,
} from "../services/financeiro/precificacao";
import { carregarContextoDeCusto } from "../services/estoque/contextoDeCusto";
import { custoUnitarioPorProduto } from "../services/estoque/custoDeProducao";
import { somenteValores } from "../services/estoque/precoDeReferencia";
import {
  ocorrenciasNoIntervalo,
  semAsMaterializadas,
  type MoldeDeDespesa,
} from "../services/financeiro/ocorrenciasFixas";
import {
  dataDoDia,
  diaDeData,
  ehDiaValido,
  hoje as diaDeHoje,
  primeiroDoMes,
  somarDias,
  ultimoDoMes,
  type DiaISO,
} from "../services/financeiro/periodo";

/**
 * As rotas do financeiro.
 *
 * Tudo que decide alguma coisa mora em `services/financeiro`, testado sem
 * banco. Aqui só se valida entrada, se busca e se devolve.
 */

const TIPOS: TipoDeLancamento[] = ["ENTRADA", "SAIDA"];

async function tenantDoSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
}

/**
 * Dinheiro como texto, nunca como `number`.
 *
 * Aceita vírgula porque é como se digita em português, e recusa zero porque
 * lançamento de R$ 0,00 não é lançamento — é uma linha que suja o extrato
 * sem mover saldo nenhum.
 */
function valorValido(bruto: unknown): Prisma.Decimal | null {
  const texto = String(bruto ?? "").trim().replace(",", ".");
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(texto)) return null;
  const d = new Prisma.Decimal(texto);
  return d.greaterThan(0) ? d : null;
}

function textoOuNulo(bruto: unknown): string | null {
  const t = String(bruto ?? "").trim();
  return t === "" ? null : t;
}

/**
 * Um id, ou nada.
 *
 * As tres primeiras linhas existem por causa de um defeito real: `Number(null)`
 * e `Number("")` valem ZERO, e `Number.isInteger(0)` e `true`. Sem elas,
 * "sem categoria" (que a tela manda como `null`) virava `categoriaId: 0`, e
 * o banco recusava a gravacao com violacao de chave estrangeira — a tela
 * mostrava "Falha ao salvar" sem dizer por que, num formulario preenchido
 * corretamente.
 *
 * `n > 0` fecha o resto: todo uso aqui e id de banco ou parametro de rota, e
 * id zero nao existe em lugar nenhum deste schema.
 */
function inteiroOuNulo(bruto: unknown): number | null {
  if (bruto === null || bruto === undefined) return null;
  if (typeof bruto === "string" && bruto.trim() === "") return null;
  const n = Number(bruto);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * O período pedido, com um padrão que é o mês corrente.
 *
 * Datas inválidas NÃO caem no padrão em silêncio: devolvem erro. Um
 * intervalo digitado errado que vira "mês atual" faz o lojista ler o mês
 * errado achando que leu o que pediu.
 */
function lerPeriodo(req: Request): { de: DiaISO; ate: DiaISO } | { erro: string } {
  const deBruto = req.query.de;
  const ateBruto = req.query.ate;

  if (deBruto === undefined && ateBruto === undefined) {
    const h = diaDeHoje();
    return { de: primeiroDoMes(h), ate: ultimoDoMes(h) };
  }
  if (!ehDiaValido(deBruto) || !ehDiaValido(ateBruto)) {
    return { erro: "Informe de e ate no formato AAAA-MM-DD." };
  }
  if (deBruto > ateBruto) {
    return { erro: "A data inicial não pode ser depois da final." };
  }
  // Um ano é o maior período que a tela desenha. Sem teto, um intervalo de
  // dez anos monta 3.650 linhas de dia e derruba o gráfico.
  if (somarDias(deBruto, 366) < ateBruto) {
    return { erro: "O período não pode passar de um ano." };
  }
  return { de: deBruto, ate: ateBruto };
}

// ============================================================
// FLUXO DE CAIXA
// ============================================================

export const obterFluxo = async (req: Request, res: Response) => {
  const periodo = lerPeriodo(req);
  if ("erro" in periodo) return res.status(400).json({ error: periodo.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const h = diaDeHoje();
    const movimentos = await carregarMovimentos(
      tenant.id,
      periodo.de,
      periodo.ate,
      h
    );
    const fluxo = montarFluxo(movimentos, periodo.de, periodo.ate, h);

    /**
     * Quais canais de venda ainda não têm regra de recebimento.
     *
     * Sem regra o padrão é dinheiro na hora, sem taxa — que é razoável e
     * pode estar errado. A tela precisa poder dizer isso em vez de deixar o
     * lojista achar que o iFood paga à vista e sem comissão.
     */
    const regras = await prisma.regraDeRecebimento.findMany({
      where: { tenantId: tenant.id, escopo: "CANAL" },
      select: { chave: true },
    });
    const comRegra = new Set(regras.map((r) => r.chave));
    const canaisUsados = await prisma.order.findMany({
      where: { id_tenant: tenant.id, isTest: false },
      select: { origem: true },
      distinct: ["origem"],
    });
    const canaisSemRegra = canaisUsados
      .map((c) => c.origem)
      .filter((c) => !comRegra.has(c))
      .sort();

    return res.status(200).json({
      ...fluxo,
      hoje: h,
      porCategoria: saidasPorCategoria(
        fluxo.movimentos.filter((m) => m.realizado)
      ),
      canaisSemRegra,
    });
  } catch (e) {
    console.error("[financeiro] falha ao montar o fluxo:", e);
    return res.status(500).json({
      error: "Falha ao montar o fluxo de caixa.",
      detalhe: (e as Error).message,
    });
  }
};

// ============================================================
// CONTAS A PAGAR
// ============================================================

/**
 * O que está em aberto — e o que já venceu.
 *
 * Vencidas entram SEMPRE, mesmo sendo de antes do período: uma conta
 * atrasada não deixa de ser devida por o mês ter virado, e uma lista que a
 * esconde é a razão de ela continuar atrasada.
 */
export const listarContas = async (req: Request, res: Response) => {
  const periodo = lerPeriodo(req);
  if ("erro" in periodo) return res.status(400).json({ error: periodo.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const h = diaDeHoje();

    const [emAberto, moldes] = await Promise.all([
      prisma.lancamento.findMany({
        where: {
          tenantId: tenant.id,
          pagoEm: null,
          // Em aberto dentro do período OU vencida a qualquer tempo.
          OR: [
            { vencimento: { gte: dataDoDia(periodo.de), lte: dataDoDia(periodo.ate) } },
            { vencimento: { lt: dataDoDia(h) } },
          ],
        },
        include: {
          categoria: { select: { id: true, nome: true } },
          fornecedor: { select: { id: true, nome: true } },
          despesaFixa: { select: { id: true, nome: true } },
        },
      }),
      prisma.despesaFixa.findMany({
        where: { tenantId: tenant.id, ativo: true },
        include: { categoria: { select: { id: true, nome: true } } },
      }),
    ]);

    // As ocorrências virtuais vão do início do mês mais antigo que importa
    // até o fim do período: o mesmo alcance das vencidas acima.
    const inicioVirtual = periodo.de < h ? periodo.de : primeiroDoMes(h);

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
    const categoriaDoMolde = new Map(moldes.map((m) => [m.id, m.categoria]));

    // Para não deixar passar uma fixa paga que esteja fora do filtro acima,
    // o dedup olha TODAS as ocorrências já materializadas do intervalo.
    const materializadas = await prisma.lancamento.findMany({
      where: {
        tenantId: tenant.id,
        despesaFixaId: { not: null },
        competencia: {
          gte: dataDoDia(primeiroDoMes(inicioVirtual)),
          lte: dataDoDia(periodo.ate),
        },
      },
      select: { despesaFixaId: true, competencia: true },
    });

    const virtuais = semAsMaterializadas(
      ocorrenciasNoIntervalo(moldesLidos, inicioVirtual, periodo.ate),
      materializadas.map((l) => ({
        despesaFixaId: l.despesaFixaId,
        competencia: l.competencia ? diaDeData(l.competencia) : null,
      }))
    );

    const contas = [
      ...emAberto.map((l) => ({
        // `lancamentoId` preenchido = já é linha no banco.
        lancamentoId: l.id,
        despesaFixaId: l.despesaFixaId,
        competencia: l.competencia ? diaDeData(l.competencia) : null,
        tipo: l.tipo,
        descricao: l.descricao,
        valor: l.valor.toFixed(2),
        vencimento: diaDeData(l.vencimento),
        categoria: l.categoria,
        fornecedor: l.fornecedor,
        observacao: l.observacao,
        emDinheiro: l.emDinheiro,
        /** Nasceu de um molde: editar o valor aqui não muda o molde. */
        deDespesaFixa: l.despesaFixaId !== null,
      })),
      ...virtuais.map((o) => ({
        // Sem id: ainda não existe linha. Pagar é que a cria.
        lancamentoId: null as number | null,
        despesaFixaId: o.despesaFixaId,
        competencia: o.competencia,
        tipo: "SAIDA" as TipoDeLancamento,
        descricao: o.nome,
        valor: o.valor.toFixed(2),
        vencimento: o.vencimento,
        categoria: categoriaDoMolde.get(o.despesaFixaId) ?? null,
        fornecedor: null,
        // Ocorrencia que ainda nao existe como linha: quem decide a forma e
        // quem for paga-la.
        emDinheiro: false,
        observacao: null,
        deDespesaFixa: true,
      })),
    ].sort(
      (a, b) =>
        a.vencimento.localeCompare(b.vencimento) ||
        a.descricao.localeCompare(b.descricao, "pt-BR")
    );

    const total = (filtro: (c: (typeof contas)[number]) => boolean) =>
      contas
        .filter(filtro)
        .reduce((acc, c) => acc.add(new Prisma.Decimal(c.valor)), new Prisma.Decimal(0))
        .toFixed(2);

    return res.status(200).json({
      hoje: h,
      contas,
      totalVencido: total((c) => c.tipo === "SAIDA" && c.vencimento < h),
      totalAVencer: total((c) => c.tipo === "SAIDA" && c.vencimento >= h),
      totalAReceber: total((c) => c.tipo === "ENTRADA"),
    });
  } catch (e) {
    console.error("[financeiro] falha ao listar contas:", e);
    return res.status(500).json({
      error: "Falha ao listar as contas.",
      detalhe: (e as Error).message,
    });
  }
};

/**
 * Dar baixa.
 *
 * Numa conta que já é linha, preenche `pagoEm`. Numa ocorrência de despesa
 * fixa que ainda é virtual, CRIA a linha já paga — é o momento em que o
 * molde vira fato. O índice único (despesaFixaId, competencia) é o que
 * impede pagar o mesmo mês duas vezes se dois cliques chegarem juntos.
 */
export const pagarConta = async (req: Request, res: Response) => {
  const lancamentoId = inteiroOuNulo(req.body?.lancamentoId);
  const despesaFixaId = inteiroOuNulo(req.body?.despesaFixaId);
  const competencia = req.body?.competencia;
  const pagoEmBruto = req.body?.pagoEm;
  const valorBruto = req.body?.valor;

  const pagoEm = ehDiaValido(pagoEmBruto) ? pagoEmBruto : diaDeHoje();

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    // ---- conta que já existe ----
    if (lancamentoId !== null) {
      const atual = await prisma.lancamento.findFirst({
        where: { id: lancamentoId, tenantId: tenant.id },
      });
      if (!atual) return res.status(404).json({ error: "Conta não encontrada." });
      if (atual.pagoEm !== null) {
        return res.status(409).json({
          error: `Esta conta já foi baixada em ${diaDeData(atual.pagoEm)}.`,
        });
      }

      // Valor ausente mantém o previsto: conta de luz que veio igual não
      // obriga ninguém a redigitar o número.
      const valor = valorBruto === undefined ? atual.valor : valorValido(valorBruto);
      if (valor === null) {
        return res.status(400).json({ error: "Valor pago inválido." });
      }

      const salvo = await prisma.lancamento.update({
        where: { id: atual.id },
        data: { pagoEm: dataDoDia(pagoEm), valor },
      });
      return res.status(200).json({ id: salvo.id, pagoEm, valor: valor.toFixed(2) });
    }

    // ---- ocorrência de despesa fixa que ainda é virtual ----
    if (despesaFixaId === null || !ehDiaValido(competencia)) {
      return res.status(400).json({
        error: "Informe a conta (lancamentoId) ou a despesa fixa e a competência.",
      });
    }
    if (competencia !== primeiroDoMes(competencia)) {
      return res.status(400).json({ error: "A competência deve ser o dia 1 do mês." });
    }

    const molde = await prisma.despesaFixa.findFirst({
      where: { id: despesaFixaId, tenantId: tenant.id },
    });
    if (!molde) return res.status(404).json({ error: "Despesa fixa não encontrada." });

    const valor = valorBruto === undefined ? molde.valor : valorValido(valorBruto);
    if (valor === null) {
      return res.status(400).json({ error: "Valor pago inválido." });
    }

    try {
      const criado = await prisma.lancamento.create({
        data: {
          tenantId: tenant.id,
          tipo: "SAIDA",
          descricao: molde.nome,
          valor,
          vencimento: dataDoDia(
            `${competencia.slice(0, 7)}-${String(
              Math.min(molde.diaVencimento, Number(ultimoDoMes(competencia).slice(8)))
            ).padStart(2, "0")}`
          ),
          pagoEm: dataDoDia(pagoEm),
          categoriaId: molde.categoriaId,
          despesaFixaId: molde.id,
          competencia: dataDoDia(competencia),
        },
      });
      return res.status(201).json({ id: criado.id, pagoEm, valor: valor.toFixed(2) });
    } catch (e) {
      // P2002 = o índice único pegou: alguém já pagou este mês.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        return res.status(409).json({
          error: "Esta despesa já foi baixada neste mês.",
        });
      }
      throw e;
    }
  } catch (e) {
    console.error("[financeiro] falha ao dar baixa:", e);
    return res.status(500).json({
      error: "Falha ao dar baixa na conta.",
      detalhe: (e as Error).message,
    });
  }
};

/** Desfazer a baixa: volta a conta para em aberto, sem apagá-la. */
export const estornarConta = async (req: Request, res: Response) => {
  const id = inteiroOuNulo(req.params.id);
  if (id === null) return res.status(400).json({ error: "Conta inválida." });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const atual = await prisma.lancamento.findFirst({
      where: { id, tenantId: tenant.id },
    });
    if (!atual) return res.status(404).json({ error: "Conta não encontrada." });
    if (atual.pagoEm === null) {
      return res.status(409).json({ error: "Esta conta não está baixada." });
    }

    await prisma.lancamento.update({ where: { id }, data: { pagoEm: null } });
    return res.status(204).send();
  } catch (e) {
    console.error("[financeiro] falha ao estornar:", e);
    return res.status(500).json({ error: "Falha ao estornar a conta." });
  }
};

// ============================================================
// LANÇAMENTOS
// ============================================================

function lerLancamento(corpo: any) {
  const tipo = String(corpo?.tipo ?? "") as TipoDeLancamento;
  if (!TIPOS.includes(tipo)) return { erro: "tipo deve ser ENTRADA ou SAIDA." };

  const descricao = String(corpo?.descricao ?? "").trim();
  if (!descricao) return { erro: "Descreva o lançamento." };

  const valor = valorValido(corpo?.valor);
  if (valor === null) {
    return { erro: "Informe um valor maior que zero, com até duas casas." };
  }

  const vencimento = corpo?.vencimento;
  if (!ehDiaValido(vencimento)) {
    return { erro: "Informe a data no formato AAAA-MM-DD." };
  }

  const pagoEmBruto = corpo?.pagoEm;
  if (pagoEmBruto !== null && pagoEmBruto !== undefined && !ehDiaValido(pagoEmBruto)) {
    return { erro: "Data de pagamento inválida." };
  }

  return {
    tipo,
    descricao,
    valor,
    vencimento: vencimento as DiaISO,
    pagoEm: (pagoEmBruto ?? null) as DiaISO | null,
    categoriaId: inteiroOuNulo(corpo?.categoriaId),
    fornecedorId: inteiroOuNulo(corpo?.fornecedorId),
    observacao: textoOuNulo(corpo?.observacao),
    // Estrito: so `true` liga. Omitir, mandar "false" como texto ou 0 cai em
    // banco, que e o caso comum — marcar a gaveta por engano inventaria
    // dinheiro na conferencia do fim do dia.
    emDinheiro: corpo?.emDinheiro === true,
  };
}

export const criarLancamento = async (req: Request, res: Response) => {
  const lido = lerLancamento(req.body);
  if ("erro" in lido) return res.status(400).json({ error: lido.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const criado = await prisma.lancamento.create({
      data: {
        tenantId: tenant.id,
        tipo: lido.tipo,
        descricao: lido.descricao,
        valor: lido.valor,
        vencimento: dataDoDia(lido.vencimento),
        pagoEm: lido.pagoEm ? dataDoDia(lido.pagoEm) : null,
        categoriaId: lido.categoriaId,
        fornecedorId: lido.fornecedorId,
        observacao: lido.observacao,
        emDinheiro: lido.emDinheiro,
      },
      select: { id: true },
    });
    return res.status(201).json({ id: criado.id });
  } catch (e) {
    console.error("[financeiro] falha ao criar lançamento:", e);
    return res.status(500).json({ error: "Falha ao salvar o lançamento." });
  }
};

export const atualizarLancamento = async (req: Request, res: Response) => {
  const id = inteiroOuNulo(req.params.id);
  if (id === null) return res.status(400).json({ error: "Lançamento inválido." });

  const lido = lerLancamento(req.body);
  if ("erro" in lido) return res.status(400).json({ error: lido.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const atual = await prisma.lancamento.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true },
    });
    if (!atual) return res.status(404).json({ error: "Lançamento não encontrado." });

    await prisma.lancamento.update({
      where: { id },
      data: {
        tipo: lido.tipo,
        descricao: lido.descricao,
        valor: lido.valor,
        vencimento: dataDoDia(lido.vencimento),
        pagoEm: lido.pagoEm ? dataDoDia(lido.pagoEm) : null,
        categoriaId: lido.categoriaId,
        fornecedorId: lido.fornecedorId,
        observacao: lido.observacao,
        emDinheiro: lido.emDinheiro,
      },
    });
    return res.status(200).json({ id });
  } catch (e) {
    console.error("[financeiro] falha ao atualizar lançamento:", e);
    return res.status(500).json({ error: "Falha ao salvar o lançamento." });
  }
};

export const excluirLancamento = async (req: Request, res: Response) => {
  const id = inteiroOuNulo(req.params.id);
  if (id === null) return res.status(400).json({ error: "Lançamento inválido." });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const atual = await prisma.lancamento.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true },
    });
    if (!atual) return res.status(404).json({ error: "Lançamento não encontrado." });

    await prisma.lancamento.delete({ where: { id } });
    return res.status(204).send();
  } catch (e) {
    console.error("[financeiro] falha ao excluir lançamento:", e);
    return res.status(500).json({ error: "Falha ao excluir o lançamento." });
  }
};

// ============================================================
// DÍVIDAS FIXAS
// ============================================================

function lerDespesaFixa(corpo: any) {
  const nome = String(corpo?.nome ?? "").trim();
  if (!nome) return { erro: "Dê um nome à despesa." };

  const valor = valorValido(corpo?.valor);
  if (valor === null) {
    return { erro: "Informe um valor maior que zero, com até duas casas." };
  }

  const diaVencimento = Number(corpo?.diaVencimento);
  if (!Number.isInteger(diaVencimento) || diaVencimento < 1 || diaVencimento > 31) {
    return { erro: "O dia de vencimento vai de 1 a 31." };
  }

  const inicio = corpo?.inicio;
  if (!ehDiaValido(inicio)) {
    return { erro: "Informe o início no formato AAAA-MM-DD." };
  }

  const fimBruto = corpo?.fim;
  if (fimBruto !== null && fimBruto !== undefined && fimBruto !== "") {
    if (!ehDiaValido(fimBruto)) return { erro: "Data de encerramento inválida." };
    if (fimBruto < inicio) {
      return { erro: "O encerramento não pode ser antes do início." };
    }
  }

  return {
    nome,
    valor,
    diaVencimento,
    inicio: inicio as DiaISO,
    fim: (fimBruto === "" ? null : fimBruto ?? null) as DiaISO | null,
    categoriaId: inteiroOuNulo(corpo?.categoriaId),
    ativo: corpo?.ativo === undefined ? true : Boolean(corpo.ativo),
    observacao: textoOuNulo(corpo?.observacao),
  };
}

export const listarDespesasFixas = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const despesas = await prisma.despesaFixa.findMany({
      where: { tenantId: tenant.id },
      include: { categoria: { select: { id: true, nome: true } } },
      orderBy: [{ ativo: "desc" }, { diaVencimento: "asc" }, { nome: "asc" }],
    });

    const h = diaDeHoje();
    const linhas = despesas.map((d) => ({
      id: d.id,
      nome: d.nome,
      valor: d.valor.toFixed(2),
      diaVencimento: d.diaVencimento,
      inicio: diaDeData(d.inicio),
      fim: d.fim ? diaDeData(d.fim) : null,
      ativo: d.ativo,
      observacao: d.observacao,
      categoria: d.categoria,
      /** Já encerrada: continua na lista, mas não gera mais nada. */
      encerrada: d.fim !== null && diaDeData(d.fim) < h,
    }));

    const mensal = linhas
      .filter((l) => l.ativo && !l.encerrada)
      .reduce((acc, l) => acc.add(new Prisma.Decimal(l.valor)), new Prisma.Decimal(0));

    return res
      .status(200)
      .json({ despesas: linhas, totalMensal: mensal.toFixed(2) });
  } catch (e) {
    console.error("[financeiro] falha ao listar despesas fixas:", e);
    return res.status(500).json({ error: "Falha ao listar as dívidas fixas." });
  }
};

export const criarDespesaFixa = async (req: Request, res: Response) => {
  const lido = lerDespesaFixa(req.body);
  if ("erro" in lido) return res.status(400).json({ error: lido.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const criada = await prisma.despesaFixa.create({
      data: {
        tenantId: tenant.id,
        nome: lido.nome,
        valor: lido.valor,
        diaVencimento: lido.diaVencimento,
        inicio: dataDoDia(lido.inicio),
        fim: lido.fim ? dataDoDia(lido.fim) : null,
        categoriaId: lido.categoriaId,
        ativo: lido.ativo,
        observacao: lido.observacao,
      },
      select: { id: true },
    });
    return res.status(201).json({ id: criada.id });
  } catch (e) {
    console.error("[financeiro] falha ao criar despesa fixa:", e);
    return res.status(500).json({ error: "Falha ao salvar a dívida fixa." });
  }
};

export const atualizarDespesaFixa = async (req: Request, res: Response) => {
  const id = inteiroOuNulo(req.params.id);
  if (id === null) return res.status(400).json({ error: "Despesa inválida." });

  const lido = lerDespesaFixa(req.body);
  if ("erro" in lido) return res.status(400).json({ error: lido.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const atual = await prisma.despesaFixa.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true },
    });
    if (!atual) return res.status(404).json({ error: "Despesa não encontrada." });

    await prisma.despesaFixa.update({
      where: { id },
      data: {
        nome: lido.nome,
        valor: lido.valor,
        diaVencimento: lido.diaVencimento,
        inicio: dataDoDia(lido.inicio),
        fim: lido.fim ? dataDoDia(lido.fim) : null,
        categoriaId: lido.categoriaId,
        ativo: lido.ativo,
        observacao: lido.observacao,
      },
    });
    return res.status(200).json({ id });
  } catch (e) {
    console.error("[financeiro] falha ao atualizar despesa fixa:", e);
    return res.status(500).json({ error: "Falha ao salvar a dívida fixa." });
  }
};

/**
 * Excluir apaga o MOLDE, não o histórico.
 *
 * As contas já pagas que nasceram dele ficam: a FK é SET NULL, e elas
 * continuam no caixa com a descrição que tinham. Apagar o dinheiro que já
 * saiu porque o cadastro foi removido seria reescrever o passado.
 */
export const excluirDespesaFixa = async (req: Request, res: Response) => {
  const id = inteiroOuNulo(req.params.id);
  if (id === null) return res.status(400).json({ error: "Despesa inválida." });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const atual = await prisma.despesaFixa.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true },
    });
    if (!atual) return res.status(404).json({ error: "Despesa não encontrada." });

    await prisma.despesaFixa.delete({ where: { id } });
    return res.status(204).send();
  } catch (e) {
    console.error("[financeiro] falha ao excluir despesa fixa:", e);
    return res.status(500).json({ error: "Falha ao excluir a dívida fixa." });
  }
};

// ============================================================
// CATEGORIAS
// ============================================================

export const listarCategorias = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const categorias = await prisma.categoriaFinanceira.findMany({
      where: { tenantId: tenant.id },
      orderBy: [{ tipo: "asc" }, { nome: "asc" }],
    });
    return res.status(200).json(categorias);
  } catch (e) {
    console.error("[financeiro] falha ao listar categorias:", e);
    return res.status(500).json({ error: "Falha ao listar as categorias." });
  }
};

/**
 * Pró-labore é dinheiro SAINDO. Marcar uma ENTRADA como pró-labore faria a
 * DRE subtrair do lucro algo que entrou, e o erro seria do tamanho do dobro
 * do valor — some da receita e aparece como retirada.
 */
function proLaboreValido(
  bruto: unknown,
  tipo: TipoDeLancamento,
): { ok: true; valor: boolean } | { ok: false; erro: string } {
  if (bruto === undefined || bruto === null) return { ok: true, valor: false };
  if (typeof bruto !== "boolean") {
    return { ok: false, erro: "proLabore deve ser true ou false." };
  }
  if (bruto && tipo !== "SAIDA") {
    return { ok: false, erro: "Pró-labore é saída de dinheiro, não entrada." };
  }
  return { ok: true, valor: bruto };
}

export const criarCategoria = async (req: Request, res: Response) => {
  const nome = String(req.body?.nome ?? "").trim();
  const tipo = String(req.body?.tipo ?? "") as TipoDeLancamento;

  if (!nome) return res.status(400).json({ error: "Dê um nome à categoria." });
  if (!TIPOS.includes(tipo)) {
    return res.status(400).json({ error: "tipo deve ser ENTRADA ou SAIDA." });
  }

  const proLabore = proLaboreValido(req.body?.proLabore, tipo);
  if (!proLabore.ok) return res.status(400).json({ error: proLabore.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const criada = await prisma.categoriaFinanceira.create({
      data: { tenantId: tenant.id, nome, tipo, proLabore: proLabore.valor },
    });
    return res.status(201).json(criada);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return res.status(409).json({ error: "Já existe uma categoria com esse nome." });
    }
    console.error("[financeiro] falha ao criar categoria:", e);
    return res.status(500).json({ error: "Falha ao salvar a categoria." });
  }
};

/**
 * Muda o nome, o ativo ou a marca de pró-labore de uma categoria.
 *
 * PATCH e não PUT: a tela do resultado só manda `proLabore`, e não tem nem
 * precisa ter o nome da categoria. Um PUT a obrigaria a reenviar o que não
 * veio mexer, e o campo esquecido voltaria apagado.
 */
export const atualizarCategoria = async (req: Request, res: Response) => {
  const id = inteiroOuNulo(req.params.id);
  if (id === null) return res.status(400).json({ error: "Categoria inválida." });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    // A categoria é lida ANTES de alterar, e com o tenantId no filtro: sem
    // isso um id de outra loja passaria pelo update sem nenhum erro.
    const atual = await prisma.categoriaFinanceira.findFirst({
      where: { id, tenantId: tenant.id },
    });
    if (!atual) return res.status(404).json({ error: "Categoria não encontrada." });

    const dados: Prisma.CategoriaFinanceiraUpdateInput = {};

    if (req.body?.nome !== undefined) {
      const nome = String(req.body.nome ?? "").trim();
      if (!nome) return res.status(400).json({ error: "Dê um nome à categoria." });
      dados.nome = nome;
    }

    if (req.body?.ativo !== undefined) {
      if (typeof req.body.ativo !== "boolean") {
        return res.status(400).json({ error: "ativo deve ser true ou false." });
      }
      dados.ativo = req.body.ativo;
    }

    if (req.body?.proLabore !== undefined) {
      // Valida contra o tipo GRAVADO, não contra um tipo vindo do corpo: o
      // tipo não é editável, e aceitá-lo aqui deixaria marcar uma ENTRADA
      // como pró-labore mandando `tipo: "SAIDA"` junto.
      const proLabore = proLaboreValido(req.body.proLabore, atual.tipo);
      if (!proLabore.ok) return res.status(400).json({ error: proLabore.erro });
      dados.proLabore = proLabore.valor;
    }

    if (Object.keys(dados).length === 0) {
      return res.status(400).json({ error: "Nada para alterar." });
    }

    const salva = await prisma.categoriaFinanceira.update({ where: { id }, data: dados });
    return res.status(200).json(salva);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return res.status(409).json({ error: "Já existe uma categoria com esse nome." });
    }
    console.error("[financeiro] falha ao atualizar categoria:", e);
    return res.status(500).json({ error: "Falha ao salvar a categoria." });
  }
};

// ============================================================
// REGRAS DE RECEBIMENTO
// ============================================================

/**
 * Quais canais e formas de pagamento existem, com a regra de cada um.
 *
 * Devolve TODOS, inclusive os sem regra: a tela precisa mostrar o iFood
 * mesmo quando ninguém configurou a comissão dele — é justamente o caso em
 * que o caixa está otimista e o lojista não sabe.
 */
export const listarRegras = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const [regras, canais, formas] = await Promise.all([
      prisma.regraDeRecebimento.findMany({ where: { tenantId: tenant.id } }),
      /**
       * Canais de TODOS os pedidos, inclusive os de teste.
       *
       * Aqui a pergunta e "quais canais existem para configurar", e um canal
       * que so teve pedido de teste existe — foi por ele que a integracao
       * foi testada. Filtrar por `isTest: false` tornava impossivel
       * cadastrar a comissao do iFood ANTES do primeiro pedido real, que e
       * exatamente quando ela precisa estar no lugar: o primeiro pedido de
       * verdade ja entraria no caixa pelo valor cheio.
       *
       * O aviso do fluxo ("canais sem regra") continua olhando so pedidos
       * reais, porque la a pergunta e outra: que canal esta distorcendo o
       * saldo AGORA.
       */
      prisma.order.findMany({
        where: { id_tenant: tenant.id },
        select: { origem: true },
        distinct: ["origem"],
      }),
      prisma.formasPagamento.findMany({
        where: { tenantId: tenant.id },
        select: { id: true, nome: true, tipo: true, ativo: true },
      }),
    ]);

    const porChave = new Map(regras.map((r) => [`${r.escopo}:${r.chave}`, r]));
    const comRegra = (escopo: string, chave: string) => {
      const r = porChave.get(`${escopo}:${chave}`);
      return {
        prazoDias: r?.prazoDias ?? null,
        taxaPercentual: r ? r.taxaPercentual.toFixed(2) : null,
      };
    };

    return res.status(200).json({
      canais: canais
        .map((c) => ({ chave: c.origem, nome: c.origem, ...comRegra("CANAL", c.origem) }))
        .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
      formasPagamento: formas
        .map((f) => ({
          chave: String(f.id),
          nome: f.nome,
          tipo: f.tipo,
          ativo: f.ativo,
          ...comRegra("FORMA_PAGAMENTO", String(f.id)),
        }))
        .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
    });
  } catch (e) {
    console.error("[financeiro] falha ao listar regras:", e);
    return res.status(500).json({ error: "Falha ao listar as regras de recebimento." });
  }
};

export const salvarRegra = async (req: Request, res: Response) => {
  const escopo = String(req.body?.escopo ?? "");
  const chave = String(req.body?.chave ?? "").trim();
  const prazoDias = Number(req.body?.prazoDias);
  const taxaTexto = String(req.body?.taxaPercentual ?? "0").trim().replace(",", ".");

  if (escopo !== "CANAL" && escopo !== "FORMA_PAGAMENTO") {
    return res.status(400).json({ error: "escopo deve ser CANAL ou FORMA_PAGAMENTO." });
  }
  if (!chave) return res.status(400).json({ error: "Informe o canal ou a forma." });
  if (!Number.isInteger(prazoDias) || prazoDias < 0 || prazoDias > 365) {
    return res.status(400).json({ error: "O prazo vai de 0 a 365 dias." });
  }
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(taxaTexto)) {
    return res.status(400).json({ error: "Taxa inválida." });
  }
  const taxa = new Prisma.Decimal(taxaTexto);
  if (taxa.lessThan(0) || taxa.greaterThan(100)) {
    return res.status(400).json({ error: "A taxa vai de 0 a 100%." });
  }

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const salva = await prisma.regraDeRecebimento.upsert({
      where: {
        tenantId_escopo_chave: { tenantId: tenant.id, escopo, chave },
      },
      update: { prazoDias, taxaPercentual: taxa },
      create: { tenantId: tenant.id, escopo, chave, prazoDias, taxaPercentual: taxa },
    });
    return res.status(200).json({
      id: salva.id,
      escopo: salva.escopo,
      chave: salva.chave,
      prazoDias: salva.prazoDias,
      taxaPercentual: salva.taxaPercentual.toFixed(2),
    });
  } catch (e) {
    console.error("[financeiro] falha ao salvar regra:", e);
    return res.status(500).json({ error: "Falha ao salvar a regra de recebimento." });
  }
};

export const excluirRegra = async (req: Request, res: Response) => {
  const id = inteiroOuNulo(req.params.id);
  if (id === null) return res.status(400).json({ error: "Regra inválida." });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const atual = await prisma.regraDeRecebimento.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true },
    });
    if (!atual) return res.status(404).json({ error: "Regra não encontrada." });

    await prisma.regraDeRecebimento.delete({ where: { id } });
    return res.status(204).send();
  } catch (e) {
    console.error("[financeiro] falha ao excluir regra:", e);
    return res.status(500).json({ error: "Falha ao excluir a regra." });
  }
};

// ============================================================
// RESULTADO (DRE)
// ============================================================

/**
 * Quanto a loja GANHOU no periodo — que nao e quanto ela TEM.
 *
 * Esta tela e por competencia: a venda de marco pertence a marco mesmo que o
 * cartao so pague em abril, e o aluguel de marco pesa em marco mesmo que so
 * seja pago em maio. O Fluxo de Caixa responde a outra pergunta, pelo dia em
 * que o dinheiro mexeu. Ter as duas e proposital: uma loja pode ter lucro e
 * nao ter caixa, e e exatamente nesse mes que ela quebra.
 */
export const obterResultado = async (req: Request, res: Response) => {
  const periodo = lerPeriodo(req);
  if ("erro" in periodo) return res.status(400).json({ error: periodo.erro });

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const dados = await carregarResultado(tenant.id, periodo.de, periodo.ate);
    const resultado = montarResultado(dados);

    return res.status(200).json({
      de: periodo.de,
      ate: periodo.ate,
      ...resultado,
      /**
       * Avisa que o CMV usou preco de insumo de HOJE para vendas de ontem.
       * Se a carne subiu 30% desde entao, o custo do mes passado sai com o
       * preco deste mes — e a margem historica fica menor do que foi.
       */
      custoPorPrecoDeHoje: dados.temEstimativa,
    });
  } catch (e) {
    console.error("[financeiro] falha ao montar o resultado:", e);
    return res.status(500).json({
      error: "Falha ao montar o resultado.",
      detalhe: (e as Error).message,
    });
  }
};

// ============================================================
// PRECIFICACAO
// ============================================================

/** Percentual vindo da query, para a tela previsualizar sem gravar. */
function percentualDaQuery(bruto: unknown): Prisma.Decimal | null {
  if (bruto === undefined || bruto === null || bruto === "") return null;
  const texto = String(bruto).trim().replace(",", ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(texto)) return null;
  const d = new Prisma.Decimal(texto);
  return d.greaterThanOrEqualTo(0) && d.lessThan(100) ? d : null;
}

const PARAMETROS_PADRAO = {
  margemDesejada: new Prisma.Decimal(20),
  impostoPercentual: new Prisma.Decimal(0),
  faturamentoBase: null as Prisma.Decimal | null,
  taxaMediaPercentual: null as Prisma.Decimal | null,
};

/**
 * O preco que cada produto precisaria ter.
 *
 * A JANELA E FIXA EM 30 DIAS, E ISSO E DELIBERADO.
 *
 * O custo fixo e MENSAL. Para virar percentual, ele precisa ser comparado a
 * um faturamento tambem mensal. Deixar escolher "ultimos 7 dias" compararia
 * um aluguel inteiro com uma semana de venda e diria que os fixos sao 80% do
 * faturamento — um numero que destruiria qualquer preco sugerido sem que
 * ninguem entendesse de onde veio.
 */
export const obterPrecificacao = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const h = diaDeHoje();
    const janela = { de: somarDias(h, -29), ate: h };

    const [salvos, produtos, contexto, dados, moldes] = await Promise.all([
      prisma.parametrosDePreco.findUnique({ where: { tenantId: tenant.id } }),
      prisma.product.findMany({
        where: { id_tenant: tenant.id },
        select: {
          id: true,
          nome: true,
          preco: true,
          ativo: true,
          category: { select: { nome: true } },
        },
      }),
      carregarContextoDeCusto(tenant.id),
      carregarResultado(tenant.id, janela.de, janela.ate),
      prisma.despesaFixa.findMany({
        where: { tenantId: tenant.id, ativo: true },
        select: { valor: true, inicio: true, fim: true },
      }),
    ]);

    const parametros = salvos ?? PARAMETROS_PADRAO;

    // ---- o custo fixo de um mes ----
    const fixosMensais = moldes
      .filter((m) => {
        // Vigente hoje: ja comecou e ainda nao acabou. Uma despesa encerrada
        // nao entra no preco de amanha.
        if (diaDeData(m.inicio) > h) return false;
        return m.fim === null || diaDeData(m.fim) >= h;
      })
      .reduce((a, m) => a.add(m.valor), new Prisma.Decimal(0));

    // ---- o faturamento de referencia ----
    const faturamentoMedido = dados.vendas.reduce(
      (a, v) => a.add(v.bruto),
      new Prisma.Decimal(0)
    );
    const informado = parametros.faturamentoBase;
    const faturamentoBase = informado ?? faturamentoMedido;

    const fixosPercentual = percentualDeFixos(fixosMensais, faturamentoBase);

    // ---- a taxa que as vendas de fato pagaram ----
    const taxaMedida = taxaMediaPonderada(dados.vendas);
    const taxaInformada = parametros.taxaMediaPercentual;

    // ---- o que a tela esta previsualizando ----
    const margem =
      percentualDaQuery(req.query.margem) ?? parametros.margemDesejada;
    const impostos =
      percentualDaQuery(req.query.imposto) ?? parametros.impostoPercentual;

    /**
     * Sem faturamento de referencia E com custo fixo a ratear, NAO HA preco
     * sugerido. Calcular com fixos 0% devolveria um preco que ignora o
     * aluguel inteiro — e e justamente o preco que alguem usaria.
     */
    const semBaseParaFixos = fixosPercentual === null && fixosMensais.greaterThan(0);

    const percentuais = {
      fixos: fixosPercentual ?? new Prisma.Decimal(0),
      taxas: taxaInformada ?? taxaMedida ?? new Prisma.Decimal(0),
      impostos,
      margem,
    };

    const soma = somaDosPercentuais(percentuais);
    const viavel = soma.lessThan(100) && !semBaseParaFixos;

    const custos = custoUnitarioPorProduto(
      produtos.map((p) => p.id),
      contexto.fichasDeProduto,
      contexto.fichasDeInsumo,
      contexto.ehProduzido,
      somenteValores(contexto.precos)
    );
    const porProduto = new Map(custos.map((c) => [c.productId, c]));

    const linhas = produtos
      .map((p) => {
        const custo = porProduto.get(p.id)!;
        const nadaPrecificado =
          custo.insumosUsados.length > 0 &&
          custo.insumosSemPreco.length === custo.insumosUsados.length;
        const custoVariavel = nadaPrecificado ? null : custo.custoUnitario;

        return montarLinhaDePreco(
          {
            productId: p.id,
            nome: p.nome,
            categoria: p.category?.nome ?? null,
            ativo: p.ativo,
            // `preco` e Float no banco; a string de 2 casas evita ruido.
            precoAtual: new Prisma.Decimal(p.preco.toFixed(2)),
            custoVariavel: viavel ? custoVariavel : null,
            semFicha: custo.semFicha,
            custoIncompleto: custo.insumosSemPreco.length > 0,
          },
          percentuais
        );
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

    return res.status(200).json({
      janela,
      base: {
        fixosMensais: fixosMensais.toFixed(2),
        faturamentoMedido: faturamentoMedido.toFixed(2),
        faturamentoBase: faturamentoBase.toFixed(2),
        usandoFaturamentoInformado: informado !== null,
        taxaMedida: taxaMedida ? taxaMedida.toFixed(2) : null,
        usandoTaxaInformada: taxaInformada !== null,
        percentuais: {
          fixos: fixosPercentual ? fixosPercentual.toFixed(2) : null,
          taxas: percentuais.taxas.toFixed(2),
          impostos: percentuais.impostos.toFixed(2),
          margem: percentuais.margem.toFixed(2),
        },
        soma: soma.toFixed(2),
        viavel,
        semBaseParaFixos,
      },
      parametros: {
        margemDesejada: parametros.margemDesejada.toFixed(2),
        impostoPercentual: parametros.impostoPercentual.toFixed(2),
        faturamentoBase: parametros.faturamentoBase
          ? parametros.faturamentoBase.toFixed(2)
          : null,
        taxaMediaPercentual: parametros.taxaMediaPercentual
          ? parametros.taxaMediaPercentual.toFixed(2)
          : null,
      },
      produtos: linhas,
    });
  } catch (e) {
    console.error("[financeiro] falha ao precificar:", e);
    return res.status(500).json({
      error: "Falha ao calcular a precificação.",
      detalhe: (e as Error).message,
    });
  }
};

export const salvarParametrosDePreco = async (req: Request, res: Response) => {
  const margem = percentualDaQuery(req.body?.margemDesejada);
  const imposto = percentualDaQuery(req.body?.impostoPercentual);

  if (margem === null) {
    return res.status(400).json({ error: "A margem vai de 0 a 99,99%." });
  }
  if (imposto === null) {
    return res.status(400).json({ error: "O imposto vai de 0 a 99,99%." });
  }

  // Vazio e `null` sao uma ESCOLHA: significam "use o medido".
  const faturamentoBruto = req.body?.faturamentoBase;
  let faturamento: Prisma.Decimal | null = null;
  if (
    faturamentoBruto !== null &&
    faturamentoBruto !== undefined &&
    faturamentoBruto !== ""
  ) {
    faturamento = valorValido(faturamentoBruto);
    if (faturamento === null) {
      return res.status(400).json({ error: "Faturamento informado inválido." });
    }
  }

  const taxaBruta = req.body?.taxaMediaPercentual;
  let taxa: Prisma.Decimal | null = null;
  if (taxaBruta !== null && taxaBruta !== undefined && taxaBruta !== "") {
    taxa = percentualDaQuery(taxaBruta);
    if (taxa === null) {
      return res.status(400).json({ error: "A taxa vai de 0 a 99,99%." });
    }
  }

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const dados = {
      margemDesejada: margem,
      impostoPercentual: imposto,
      faturamentoBase: faturamento,
      taxaMediaPercentual: taxa,
    };

    const salvo = await prisma.parametrosDePreco.upsert({
      where: { tenantId: tenant.id },
      update: dados,
      create: { tenantId: tenant.id, ...dados },
    });

    return res.status(200).json({
      margemDesejada: salvo.margemDesejada.toFixed(2),
      impostoPercentual: salvo.impostoPercentual.toFixed(2),
      faturamentoBase: salvo.faturamentoBase ? salvo.faturamentoBase.toFixed(2) : null,
      taxaMediaPercentual: salvo.taxaMediaPercentual
        ? salvo.taxaMediaPercentual.toFixed(2)
        : null,
    });
  } catch (e) {
    console.error("[financeiro] falha ao salvar parâmetros de preço:", e);
    return res.status(500).json({ error: "Falha ao salvar os parâmetros." });
  }
};

// ============================================================
// AJUSTE DE CAIXA
// ============================================================

/**
 * Saldo CONTADO, que e outra coisa de um valor de lancamento.
 *
 * `valorValido` recusa zero e negativo de proposito — lancamento de R$ 0,00
 * nao e lancamento. Mas "quanto tem no caixa" pode legitimamente ser zero
 * (gaveta vazia) ou negativo (a loja gastou mais do que entrou), e recusar
 * esses dois faria o ajuste falhar justamente nos casos em que ele mais
 * importa.
 */
function saldoValido(bruto: unknown): Prisma.Decimal | null {
  const texto = String(bruto ?? "").trim().replace(",", ".");
  if (!/^-?\d{1,13}(\.\d{1,2})?$/.test(texto)) return null;
  return new Prisma.Decimal(texto);
}

/**
 * O saldo realizado ATE O FIM DE `dia` — nao o do periodo que a tela mostra.
 *
 * A diferenca importa: se o lojista estiver olhando o mes passado, o saldo
 * final daquela tela e o de 31 dias atras. A referencia do ajuste e sempre
 * o dia CONFERIDO, e nao o recorte que a tela desenha.
 *
 * `hoje` continua entrando a parte, e nao e o mesmo que `dia`: ele decide o
 * que ja caiu na conta. Venda no cartao de 28/11 com credito em 02/12 nao
 * estava na gaveta em 28/11, e so vira saldo quando o credito acontece.
 */
async function saldosDoDia(tenantId: number, dia: DiaISO, hoje: DiaISO) {
  const movimentos = await carregarMovimentos(tenantId, dia, dia, hoje);
  // montarFluxo com de=ate=dia devolve saldoInicial (tudo que ja aconteceu
  // antes) somado ao que aconteceu no dia — que e a definicao.
  const fluxo = montarFluxo(movimentos, dia, dia, hoje);
  return {
    total: new Prisma.Decimal(fluxo.saldoFinal),
    dinheiro: new Prisma.Decimal(fluxo.saldoEmDinheiro),
  };
}

/** Qual das duas contas esta sendo conferida. */
type EscopoDoAjuste = "TOTAL" | "DINHEIRO";

function escopoValido(bruto: unknown): EscopoDoAjuste | null {
  // Ausente vira TOTAL: e o que a rota ja fazia antes de existir o escopo,
  // e cliente antigo nao pode mudar de comportamento por omissao.
  if (bruto === undefined || bruto === null || bruto === "") return "TOTAL";
  return bruto === "TOTAL" || bruto === "DINHEIRO" ? bruto : null;
}

export const obterSaldoDoCaixa = async (req: Request, res: Response) => {
  const h = diaDeHoje();

  // O dia conferido manda na REFERENCIA. Ler o saldo de hoje e lancar o
  // ajuste em 28/11 compararia duas coisas diferentes, entao a mesma data
  // que vai no lancamento tem de vir ja nesta leitura.
  const conferencia = diaDaConferencia(req.query.dia, h);
  if (!conferencia.ok) {
    return res.status(400).json({ error: conferencia.erro });
  }

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const saldos = await saldosDoDia(tenant.id, conferencia.dia, h);
    return res.status(200).json({
      saldo: saldos.total.toFixed(2),
      saldoEmDinheiro: saldos.dinheiro.toFixed(2),
      dia: conferencia.dia,
      hoje: h,
    });
  } catch (e) {
    console.error("[financeiro] falha ao ler o saldo do caixa:", e);
    return res.status(500).json({ error: "Falha ao ler o saldo do caixa." });
  }
};

/**
 * "Contei o caixa e deu isto." O sistema lanca a diferenca.
 *
 * A DIFERENCA E CALCULADA AQUI, nao no navegador. A tela leu o saldo ha
 * alguns segundos e uma venda pode ter entrado nesse meio tempo; se ela
 * mandasse a diferenca ja pronta, o ajuste corrigiria contra um numero
 * velho e deixaria o caixa errado por outro motivo. O cliente manda o FATO
 * que ele observou — quanto tem na gaveta — e o fato nao envelhece.
 */
export const ajustarCaixa = async (req: Request, res: Response) => {
  const contado = saldoValido(req.body?.saldoContado);
  if (contado === null) {
    return res.status(400).json({
      error: "Informe quanto há no caixa, com até duas casas decimais.",
    });
  }

  const escopo = escopoValido(req.body?.escopo);
  if (escopo === null) {
    return res.status(400).json({ error: "Escopo inválido." });
  }

  const h = diaDeHoje();
  const conferencia = diaDaConferencia(req.body?.dia, h);
  if (!conferencia.ok) {
    return res.status(400).json({ error: conferencia.erro });
  }
  const dia = conferencia.dia;

  try {
    const tenant = await tenantDoSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const saldos = await saldosDoDia(tenant.id, dia, h);
    const calculado = escopo === "DINHEIRO" ? saldos.dinheiro : saldos.total;
    const ajuste = calcularAjuste(calculado, contado);

    if (!ajuste.precisa) {
      // 200, nao 400: o lojista fez a coisa certa e o caixa bate. Nao ha o
      // que corrigir, e dizer isso e a resposta util.
      return res.status(200).json({
        ajustado: false,
        escopo,
        dia,
        saldo: calculado.toFixed(2),
        mensagem: "O caixa já bate. Nenhum lançamento foi criado.",
      });
    }

    // A categoria nasce sozinha, uma por tipo. Sem ela o ajuste cairia em
    // "Sem categoria" no grafico de para-onde-foi-o-dinheiro, misturado com
    // despesa que o lojista so esqueceu de classificar.
    const categoria = await prisma.categoriaFinanceira.upsert({
      where: {
        tenantId_tipo_nome: {
          tenantId: tenant.id,
          tipo: ajuste.tipo,
          nome: CATEGORIA_AJUSTE,
        },
      },
      update: {},
      create: { tenantId: tenant.id, tipo: ajuste.tipo, nome: CATEGORIA_AJUSTE },
      select: { id: true },
    });

    const observacaoDoLojista = textoOuNulo(req.body?.observacao);
    const lancamento = await prisma.lancamento.create({
      data: {
        tenantId: tenant.id,
        tipo: ajuste.tipo,
        descricao:
          escopo === "DINHEIRO" ? `${CATEGORIA_AJUSTE} (dinheiro)` : CATEGORIA_AJUSTE,
        valor: ajuste.valor,
        // A data e a da CONTAGEM, nao a da digitacao: e no dia conferido
        // que a gaveta tinha aquele dinheiro. Datar de hoje um ajuste de
        // sabado deixaria sabado errado para sempre no extrato.
        vencimento: dataDoDia(dia),
        // Pago na hora: o dinheiro ja esta (ou ja nao esta) na gaveta. Sem
        // `pagoEm` o ajuste entraria como previsto e o saldo seguiria
        // errado — que e exatamente o que se veio corrigir.
        pagoEm: dataDoDia(dia),
        categoriaId: categoria.id,
        // Ajuste de gaveta PRECISA ser dinheiro: senao ele corrige o saldo
        // total, deixa o da gaveta intacto, e a conferencia de amanha acusa
        // a mesma diferenca de novo, para sempre.
        emDinheiro: escopo === "DINHEIRO",
        observacao: [
          observacaoDoAjuste(calculado, contado, dia, h),
          observacaoDoLojista,
        ]
          .filter(Boolean)
          .join(" "),
      },
      select: { id: true },
    });

    return res.status(201).json({
      ajustado: true,
      escopo,
      dia,
      id: lancamento.id,
      tipo: ajuste.tipo,
      valor: ajuste.valor.toFixed(2),
      saldoAnterior: calculado.toFixed(2),
      saldo: contado.toFixed(2),
    });
  } catch (e) {
    console.error("[financeiro] falha ao ajustar o caixa:", e);
    return res.status(500).json({ error: "Falha ao ajustar o caixa." });
  }
};
