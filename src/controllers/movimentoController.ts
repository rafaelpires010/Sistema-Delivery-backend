import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { aplicarMovimentos, travarLotesDoInsumo } from "../services/estoque/aplicarMovimentos";
import { ExtendedRequest } from "../types/extended-request";

/** `null` se `valor` não representar um decimal finito válido. */
function parseDecimal(valor: unknown): Prisma.Decimal | null {
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  try {
    const d = new Prisma.Decimal(valor);
    if (!d.isFinite()) return null;
    return d;
  } catch {
    return null;
  }
}

/** `null` se `valor` não representar um id inteiro válido. */
function parseId(valor: unknown): number | null {
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const n = Number(valor);
  return Number.isInteger(n) ? n : null;
}

/**
 * `validade` é opcional (ISO `YYYY-MM-DD`). Ausente/`null` vira `null`.
 * Presente e não parseável é erro do CLIENTE (400) — deixar um `Date`
 * inválido chegar no Prisma produziria 500 com mensagem inútil.
 */
function parseValidade(valor: unknown): { ok: true; value: Date | null } | { ok: false } {
  if (valor === undefined || valor === null) return { ok: true, value: null };
  if (typeof valor !== "string") return { ok: false };
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return { ok: false };
  return { ok: true, value: data };
}

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

/** Converte embalagem para unidade base: 2 caixas x 10.000 g = 20.000 g. */
export function quantidadeDaEntrada(
  quantidadeEmbalagem: Prisma.Decimal,
  fatorConversao: Prisma.Decimal
): Prisma.Decimal {
  return quantidadeEmbalagem.mul(fatorConversao);
}

/**
 * O movimento de ajuste de inventário grava a DIFERENÇA entre a contagem
 * física e o saldo do sistema, nunca o total contado. Gravar o total
 * quebraria a invariante central do subsistema: SUM(razão) == saldo.
 */
export function calcularAjuste(
  saldoSistema: Prisma.Decimal,
  quantidadeContada: Prisma.Decimal
): Prisma.Decimal {
  return quantidadeContada.sub(saldoSistema);
}

/**
 * Média ponderada de custo sobre lotes já carregados em memória. Postgres
 * recusa `FOR UPDATE` combinado com função de agregação na mesma SELECT
 * ("FOR UPDATE is not allowed with aggregate functions") — por isso quem
 * chama esta função trava as linhas primeiro, com travarLotesDoInsumo (a
 * única forma correta — ver aplicarMovimentos.ts), e agrega aqui, em
 * memória.
 *
 * O CHAMADOR é responsável por filtrar a lista antes de passar pra cá:
 * `lotes.filter(l => !l.semOrigem && l.quantidade.greaterThan(0))`. Esta
 * função não filtra nada sozinha — se o lote virtual (semOrigem) entrar na
 * lista, ele pondera o custo com 0 (o custo dele nunca é uma compra real),
 * puxando a média pra baixo mesmo quando ninguém pagou aquele preço.
 */
function mediaPonderada(
  lotes: { quantidade: Prisma.Decimal; custoUnitario: Prisma.Decimal }[]
): Prisma.Decimal {
  let somaQtd = new Prisma.Decimal(0);
  let somaValor = new Prisma.Decimal(0);
  for (const lote of lotes) {
    somaQtd = somaQtd.add(lote.quantidade);
    somaValor = somaValor.add(lote.quantidade.mul(lote.custoUnitario));
  }
  return somaQtd.greaterThan(0) ? somaValor.div(somaQtd) : new Prisma.Decimal(0);
}

type Contexto =
  | { erro: string; status: 404 }
  | { tenant: { id: number }; insumo: { id: number } };

/** Resolve tenant e insumo (ambos escopados ao mesmo tenant) a partir do slug e do id enviado. */
async function contexto(
  tenantSlug: string,
  insumoId: number | null
): Promise<Contexto> {
  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return { erro: "Tenant não encontrado.", status: 404 };
  if (insumoId === null) return { erro: "Insumo não encontrado.", status: 404 };

  const insumo = await prisma.insumo.findFirst({
    where: { id: insumoId, tenantId: tenant.id },
  });
  if (!insumo) return { erro: "Insumo não encontrado.", status: 404 };
  return { tenant, insumo };
}

export const registrarEntrada = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const {
      insumoId,
      quantidade,
      fatorConversao,
      custoTotal,
      validade,
      fornecedorId,
    } = req.body as {
      insumoId?: unknown;
      quantidade?: unknown;
      fatorConversao?: unknown;
      custoTotal?: unknown;
      validade?: unknown;
      fornecedorId?: unknown;
    };

    const qtdEmbalagem = parseDecimal(quantidade);
    if (!qtdEmbalagem || qtdEmbalagem.lessThanOrEqualTo(0)) {
      return res.status(400).json({ error: "quantidade deve ser maior que zero." });
    }

    const fator = parseDecimal(fatorConversao ?? "1");
    if (!fator || fator.lessThanOrEqualTo(0)) {
      return res.status(400).json({ error: "fatorConversao deve ser maior que zero." });
    }

    const custoTotalParsed = parseDecimal(custoTotal);
    if (!custoTotalParsed || custoTotalParsed.lessThan(0)) {
      return res.status(400).json({ error: "custoTotal inválido." });
    }

    const validadeParsed = parseValidade(validade);
    if (!validadeParsed.ok) {
      return res.status(400).json({ error: "validade inválida. Use o formato YYYY-MM-DD." });
    }

    const ctx = await contexto(tenantSlug, parseId(insumoId));
    if ("erro" in ctx) return res.status(ctx.status).json({ error: ctx.erro });

    // Fornecedor e opcional, mas se vier tem de ser deste tenant. Sem esta
    // checagem um id de outro tenant entraria no lote e o historico de
    // compras apontaria para fora. 400 e nao 403: e dado invalido no
    // corpo, nao falta de acesso do chamador.
    let fornecedorDoLote: number | null = null;
    if (fornecedorId !== undefined && fornecedorId !== null) {
      const idFornecedor = Number(fornecedorId);
      if (!Number.isInteger(idFornecedor) || idFornecedor <= 0) {
        return res.status(400).json({ error: "fornecedorId inválido." });
      }
      const fornecedor = await prisma.fornecedor.findFirst({
        where: { id: idFornecedor, tenantId: ctx.tenant.id },
        select: { id: true },
      });
      if (!fornecedor) {
        return res
          .status(400)
          .json({ error: "Fornecedor não encontrado neste estabelecimento." });
      }
      fornecedorDoLote = fornecedor.id;
    }

    const qtd = quantidadeDaEntrada(qtdEmbalagem, fator);
    const custoUnitario = custoTotalParsed.div(qtd);

    await prisma.$transaction((tx) =>
      aplicarMovimentos(
        tx,
        [
          {
            insumoId: ctx.insumo.id,
            quantidade: qtd,
            tipo: "ENTRADA_COMPRA",
            custoUnitario,
            validade: validadeParsed.value,
            fornecedorId: fornecedorDoLote,
          },
        ],
        { tenantId: ctx.tenant.id, userTenantId: (req as ExtendedRequest).userTenantId }
      )
    );

    return res.status(201).json({
      ok: true,
      quantidade: qtd.toString(),
      custoUnitario: custoUnitario.toString(),
    });
  } catch (e) {
    console.error("Erro ao registrar entrada de estoque:", e);
    return res.status(500).json({ error: "Erro ao registrar entrada de estoque." });
  }
};

export const registrarPerda = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const { insumoId, quantidade, motivo } = req.body as {
      insumoId?: unknown;
      quantidade?: unknown;
      motivo?: unknown;
    };

    if (typeof motivo !== "string" || !motivo.trim()) {
      return res.status(400).json({ error: "Motivo é obrigatório em perda." });
    }

    const qtd = parseDecimal(quantidade);
    if (!qtd || qtd.lessThanOrEqualTo(0)) {
      return res.status(400).json({ error: "quantidade deve ser maior que zero." });
    }

    const ctx = await contexto(tenantSlug, parseId(insumoId));
    if ("erro" in ctx) return res.status(ctx.status).json({ error: ctx.erro });

    await prisma.$transaction((tx) =>
      aplicarMovimentos(
        tx,
        [{ insumoId: ctx.insumo.id, quantidade: qtd.negated(), tipo: "PERDA" }],
        { tenantId: ctx.tenant.id, userTenantId: (req as ExtendedRequest).userTenantId, motivo: motivo.trim() }
      )
    );

    return res.status(201).json({ ok: true, quantidade: qtd.negated().toString() });
  } catch (e) {
    console.error("Erro ao registrar perda de estoque:", e);
    return res.status(500).json({ error: "Erro ao registrar perda de estoque." });
  }
};

export const registrarAjuste = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const { insumoId, quantidadeContada, motivo } = req.body as {
      insumoId?: unknown;
      quantidadeContada?: unknown;
      motivo?: unknown;
    };

    if (typeof motivo !== "string" || !motivo.trim()) {
      return res.status(400).json({ error: "Motivo é obrigatório em ajuste." });
    }

    const contada = parseDecimal(quantidadeContada);
    if (!contada || contada.lessThan(0)) {
      return res
        .status(400)
        .json({ error: "quantidadeContada deve ser um decimal maior ou igual a zero." });
    }

    const ctx = await contexto(tenantSlug, parseId(insumoId));
    if ("erro" in ctx) return res.status(ctx.status).json({ error: ctx.erro });

    // A leitura do saldo PRECISA acontecer dentro
    // da mesma transação que grava o ajuste — ler fora e escrever depois
    // (TOCTOU) deixa invisível um movimento concorrente que mude o saldo
    // nesse intervalo, e o ajuste para de refletir a contagem física real
    // (a única coisa que ele promete).
    //
    // A trava que fecha essa TOCTOU é travarLotesDoInsumo(), NÃO um
    // `SELECT ... FOR UPDATE` direto em "Stock". Uma versão anterior
    // travava Stock aqui primeiro e os lotes depois — a ordem inversa da
    // que aplicarMovimentos (chamado logo abaixo) usa, que trava os lotes
    // primeiro e só toca Stock por último, em recalcularAgregado. Duas
    // transações pedindo os mesmos dois recursos em ordens opostas é a
    // receita clássica de deadlock: um ajuste concorrente com uma venda no
    // mesmo insumo batia em 40P01 (Postgres "deadlock detected") assim que
    // as duas travas se cruzavam. Corrigido travando SÓ os lotes aqui, na
    // mesma ordem que todo o resto do sistema usa, e lendo "Stock" DEPOIS,
    // sem FOR UPDATE — ver comentário abaixo sobre por que isso continua
    // seguro contra a TOCTOU.
    const resultado = await prisma.$transaction(
      async (tx) => {
        // Stock.custoMedio foi aposentado (o estoque agora é por lote): o
        // custo vigente agora é
        // a média ponderada dos LOTES reais de quantidade positiva — travados
        // aqui via travarLotesDoInsumo (a ÚNICA forma correta, ver
        // aplicarMovimentos.ts) e agregados em memória (ver mediaPonderada).
        // O lote virtual entra na trava (sempre entra) mas é excluído da
        // média: seu custo não é uma compra real e poluiria a média para
        // baixo — ver aplicarMovimentos.test.ts.
        const { lotes } = await travarLotesDoInsumo(tx, ctx.insumo.id, ctx.tenant.id);
        const lotesPositivos = lotes.filter(
          (l) => !l.semOrigem && l.quantidade.greaterThan(0)
        );
        const custoMedioAtual = mediaPonderada(lotesPositivos);

        // Lê "Stock" SEM FOR UPDATE, e só DEPOIS de já segurar a trava de
        // TODOS os lotes do insumo acima: enquanto esta transação não
        // libera essa trava, nenhuma outra transação consegue rodar
        // aplicarMovimentos neste insumo (todo caminho dele passa por
        // travarLotesDoInsumo primeiro) — e é aplicarMovimentos, sempre, quem
        // muda Stock.quantidade (recalcularAgregado). Sem um concorrente
        // capaz de escrever Stock, a leitura solta abaixo não corre TOCTOU:
        // o valor não pode mudar sob nós até este commit.
        const [linha] = await tx.$queryRaw<{ quantidade: Prisma.Decimal }[]>`
          SELECT quantidade FROM "Stock"
          WHERE "insumoId" = ${ctx.insumo.id}
        `;
        // Stock pode ainda não existir (ajuste sem saldo prévio): trata como
        // saldo zero, sem falhar — não há linha física para travar aqui.
        const saldoSistema = linha ? new Prisma.Decimal(linha.quantidade) : new Prisma.Decimal(0);

        const diferenca = calcularAjuste(saldoSistema, contada);

        if (diferenca.isZero()) {
          return { diferenca, aplicado: false as const };
        }

        await aplicarMovimentos(
          tx,
          [
            {
              insumoId: ctx.insumo.id,
              quantidade: diferenca,
              tipo: "AJUSTE_INVENTARIO",
              // AJUSTE positivo é uma entrada e precisa de custoUnitario; usamos
              // o custo médio vigente do insumo, lido sob a mesma trava acima
              // (ou 0 se ainda não há saldo). Em ajuste negativo esse valor é
              // ignorado por aplicarMovimentos (saída consome ao custo vigente).
              custoUnitario: custoMedioAtual,
            },
          ],
          { tenantId: ctx.tenant.id, userTenantId: (req as ExtendedRequest).userTenantId, motivo: motivo.trim() }
        );
        return { diferenca, aplicado: true as const };
      },
      { timeout: 15000 }
    );

    if (!resultado.aplicado) {
      return res.json({ ok: true, diferenca: "0", observacao: "Sem divergência." });
    }
    return res.status(201).json({ ok: true, diferenca: resultado.diferenca.toString() });
  } catch (e) {
    console.error("Erro ao registrar ajuste de inventário:", e);
    return res.status(500).json({ error: "Erro ao registrar ajuste de inventário." });
  }
};

/**
 * Custo unitário do produzido = custo dos insumos consumidos / rendimento total.
 *
 * Stock.custoMedio foi aposentado (o estoque agora é por lote): o custo de
 * cada insumo consumido agora vem dos LOTES reais que o FEFO consumiria —
 * a média ponderada dos lotes de quantidade positiva, SEM o lote virtual
 * (custo sem procedência, poluiria a média — ver aplicarMovimentos.test.ts).
 *
 * Precisa rodar DENTRO da mesma transação que vai gravar o
 * consumo e a entrada, travando os lotes — a mesma razão do ajuste de
 * inventário (ver registrarAjuste). Ler fora da transação cozinharia um
 * custo que um movimento concorrente já pode ter mudado até o commit,
 * silenciosamente.
 *
 * A trava aqui precisa cobrir o MESMO conjunto de insumos, na
 * MESMA ordem, que aplicarMovimentos vai travar logo em seguida — consumidos
 * + produzido, ascendente por insumoId. Travar só os consumidos aqui e deixar
 * o produzido ser travado por último (por aplicarMovimentos, dentro do seu
 * próprio conjunto maior) quebra a ordem global de aquisição sempre que o id
 * do produzido não é o maior do conjunto: duas produções concorrentes e
 * mutuamente dependentes (A produz P1 consumindo P2, B produz P2 consumindo
 * P1) travariam em sentidos opostos e deadlockariam. O detectarCiclo da
 * criação da ficha barra esse cenário hoje, mas uma garantia de deadlock
 * não deveria depender de outra camada continuar correta — por isso o
 * produzido entra no mesmo laço de trava abaixo, mesmo sem precisar do custo
 * dele.
 *
 * A trava por insumo abaixo é travarLotesDoInsumo() —
 * a única forma correta (ver aplicarMovimentos.ts). Uma versão anterior
 * usava `SELECT ... FROM "StockLote" WHERE quantidade > 0 FOR UPDATE`
 * direto, que PULA o lote virtual (ele fica em 0 no estado normal, então
 * nunca aparece nesse filtro) — mas todo outro caminho do sistema,
 * inclusive uma venda concorrente no mesmo insumo, trava o virtual
 * PRIMEIRO. Duas transações travando conjuntos diferentes de recursos no
 * mesmo insumo é deadlock na certa; foi reproduzido com 40P01 contra uma
 * venda concorrente, sem "Stock" estar envolvido.
 */
async function custoDaProducao(
  tx: Prisma.TransactionClient,
  tenantId: number,
  itens: { insumoId: number; quantidade: Prisma.Decimal }[],
  vezes: Prisma.Decimal,
  rendimento: Prisma.Decimal,
  insumoProduzidoId: number
): Promise<Prisma.Decimal> {
  // Trava o conjunto COMPLETO (consumidos + produzido) em ordem crescente,
  // igualando a ordem que aplicarMovimentos usa depois. Sem isto, a ordem de
  // aquisicao difere e abre deadlock (ver docstring acima).
  const ids = [...new Set([...itens.map((i) => i.insumoId), insumoProduzidoId])].sort(
    (a, b) => a - b
  );

  let total = new Prisma.Decimal(0);
  for (const insumoId of ids) {
    const { lotes } = await travarLotesDoInsumo(tx, insumoId, tenantId);
    const item = itens.find((i) => i.insumoId === insumoId);
    if (!item) continue; // o produzido entra só para travar
    const lotesPositivos = lotes.filter(
      (l) => !l.semOrigem && l.quantidade.greaterThan(0)
    );
    total = total.add(item.quantidade.mul(vezes).mul(mediaPonderada(lotesPositivos)));
  }

  const rendimentoTotal = rendimento.mul(vezes);
  return rendimentoTotal.isZero() ? new Prisma.Decimal(0) : total.div(rendimentoTotal);
}

/**
 * Produção interna: consome a ficha do insumo produzido e gera saldo dele.
 * Duas pernas no mesmo movimento — PRODUCAO_CONSUMO negativo em cada
 * insumo da ficha, e PRODUCAO_ENTRADA positivo no insumo produzido —
 * aplicadas na mesma transação. Uma sem a outra corromperia o estoque.
 */
export const registrarProducao = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const { insumoId, execucoes } = req.body as {
      insumoId?: unknown;
      execucoes?: unknown;
    };

    const vezes = parseDecimal(execucoes ?? "1");
    if (!vezes || vezes.lessThanOrEqualTo(0)) {
      return res.status(400).json({ error: "execucoes deve ser maior que zero." });
    }

    const ctx = await contexto(tenantSlug, parseId(insumoId));
    if ("erro" in ctx) return res.status(ctx.status).json({ error: ctx.erro });

    const ficha = await prisma.fichaTecnica.findUnique({
      where: { insumoId: ctx.insumo.id },
      include: { itens: true },
    });
    if (!ficha || ficha.itens.length === 0) {
      return res
        .status(400)
        .json({ error: "Insumo não tem ficha de produção cadastrada." });
    }

    // custoDaProducao entra na mesma transação que aplica os
    // movimentos — ver o comentário na função. As duas pernas continuam
    // atômicas entre si (já eram); o que muda é que o custo que alimenta a
    // perna de entrada agora vem de uma leitura travada, não de uma leitura
    // solta antes da transação abrir.
    const resultado = await prisma.$transaction(
      async (tx) => {
        const custoUnitario = await custoDaProducao(
          tx,
          ctx.tenant.id,
          ficha.itens,
          vezes,
          ficha.rendimento,
          ctx.insumo.id
        );

        const consumos = ficha.itens.map((i) => ({
          insumoId: i.insumoId,
          quantidade: i.quantidade.mul(vezes).negated(),
          tipo: "PRODUCAO_CONSUMO" as const,
        }));

        const producao = {
          insumoId: ctx.insumo.id,
          quantidade: ficha.rendimento.mul(vezes),
          tipo: "PRODUCAO_ENTRADA" as const,
          custoUnitario,
        };

        await aplicarMovimentos(tx, [...consumos, producao], { tenantId: ctx.tenant.id, userTenantId: (req as ExtendedRequest).userTenantId });

        return { custoUnitario, quantidadeProduzida: producao.quantidade };
      },
      { timeout: 15000 }
    );

    return res.status(201).json({
      ok: true,
      produzido: resultado.quantidadeProduzida.toString(),
      custoUnitario: resultado.custoUnitario.toString(),
    });
  } catch (e) {
    console.error("Erro ao registrar produção interna:", e);
    return res.status(500).json({ error: "Erro ao registrar produção interna." });
  }
};

export const listarMovimentos = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const { insumoId, desde, ate } = req.query as {
      insumoId?: string;
      desde?: string;
      ate?: string;
    };

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const idFiltro = insumoId !== undefined ? parseId(insumoId) : undefined;
    if (insumoId !== undefined && idFiltro === null) {
      return res.status(400).json({ error: "insumoId inválido." });
    }

    const movs = await prisma.stockMovement.findMany({
      where: {
        tenantId: tenant.id,
        ...(idFiltro ? { insumoId: idFiltro } : {}),
        ...(desde || ate
          ? {
              created_at: {
                ...(desde ? { gte: new Date(desde) } : {}),
                ...(ate ? { lte: new Date(ate) } : {}),
              },
            }
          : {}),
      },
      include: {
        insumo: { select: { nome: true, unidadeBase: true } },
        // O lote e a razao de ser desta reescrita: sem ele na resposta,
        // saber QUAL lote uma saida consumiu exige ler o Postgres na mao —
        // achado na verificacao ponta a ponta do fluxo de venda.
        lote: { select: { validade: true, semOrigem: true } },
      },
      orderBy: { id: "desc" },
      take: 500,
    });

    return res.json(
      movs.map((m) => ({
        id: m.id,
        insumoId: m.insumoId,
        insumo: m.insumo.nome,
        unidade: m.insumo.unidadeBase,
        tipo: m.tipo,
        quantidade: m.quantidade.toString(),
        custoUnitario: m.custoUnitario.toString(),
        saldoApos: m.saldoApos.toString(),
        orderId: m.orderId,
        // Campos novos, aditivos: o frontend ja construido ignora o que
        // nao conhece. loteId nulo = movimento da era pre-lote.
        loteId: m.loteId,
        loteValidade: m.lote?.validade ?? null,
        loteSemOrigem: m.lote?.semOrigem ?? null,
        motivo: m.motivo,
        data: m.created_at,
      }))
    );
  } catch (e) {
    console.error("Erro ao listar movimentos de estoque:", e);
    return res.status(500).json({ error: "Erro ao listar movimentos de estoque." });
  }
};
