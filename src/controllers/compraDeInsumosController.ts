import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
import type { MovimentoInput } from "../services/estoque/aplicarMovimentos";
import {
  custoAprendidoPorInsumo,
  custoUnitarioDaLinha,
  diferencaDoTotal,
  lerCompra,
  quantidadeEmUnidadeBase,
  totalDaCompra,
} from "../services/estoque/compraDeInsumos";
import { dataDoDia, diaDeData, ehDiaValido, instanteDoDia } from "../services/financeiro/periodo";
import { ExtendedRequest } from "../types/extended-request";

/**
 * A compra de insumos: a nota que chegou junto com a mercadoria.
 *
 * UMA TRANSAÇÃO, DOIS REGISTROS. A compra entra como documento (Compra,
 * CompraItem) e como entradas no razão de estoque (StockMovement, StockLote)
 * ao mesmo tempo. Duas rotas separadas deixariam a nota gravada sem o
 * estoque — ou o estoque sem a nota — e ninguém descobriria até alguém
 * perguntar por que o saldo não bate.
 *
 * O RAZÃO CONTINUA MANDANDO NO SALDO. O documento guarda o que o razão não
 * tem lugar para guardar (a nota como unidade, o total conferido, de quem
 * veio) e aponta para os lotes que criou. Se os dois discordarem, o razão
 * está certo: é ele que tem trigger de append-only e invariante checada.
 */

/** Quanto tempo a transação pode segurar as travas dos lotes. */
const TIMEOUT_MS = 30_000;

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
}

export const registrarCompra = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) {
      return res.status(404).json({ error: "Estabelecimento não encontrado." });
    }

    const leitura = lerCompra(req.body);
    if (!leitura.ok) return res.status(400).json({ error: leitura.erro });
    const { compra } = leitura;

    /**
     * Os insumos são buscados POR TENANT, não por id solto: um id de outro
     * estabelecimento no corpo entraria no estoque alheio. 400 e não 403 —
     * é dado inválido no corpo, não falta de acesso de quem chamou.
     */
    const ids = [...new Set(compra.itens.map((i) => i.insumoId))];
    const insumos = await prisma.insumo.findMany({
      where: { id: { in: ids }, tenantId: tenant.id },
      select: { id: true, nome: true, unidadeBase: true, custoInformado: true },
    });
    const porId = new Map(insumos.map((i) => [i.id, i]));
    const faltando = ids.filter((id) => !porId.has(id));
    if (faltando.length > 0) {
      return res.status(400).json({
        error: "Há insumo que não existe neste estabelecimento na lista.",
      });
    }

    if (compra.fornecedorId !== null) {
      const fornecedor = await prisma.fornecedor.findFirst({
        where: { id: compra.fornecedorId, tenantId: tenant.id },
        select: { id: true },
      });
      if (!fornecedor) {
        return res
          .status(400)
          .json({ error: "Fornecedor não encontrado neste estabelecimento." });
      }
    }

    /**
     * Os movimentos saem na MESMA ORDEM das linhas da nota — é por essa
     * ordem que o lote criado por cada linha volta de `aplicarMovimentos` e
     * encontra o seu item de novo.
     */
    const movimentos: MovimentoInput[] = compra.itens.map((linha) => ({
      insumoId: linha.insumoId,
      quantidade: quantidadeEmUnidadeBase(linha),
      tipo: "ENTRADA_COMPRA" as const,
      custoUnitario: custoUnitarioDaLinha(linha),
      validade: linha.validade ? dataDoDia(linha.validade) : null,
      fornecedorId: compra.fornecedorId,
      // O dia da COMPRA, não o do registro: é este carimbo que o caixa lê.
      quando: instanteDoDia(compra.data),
    }));

    const criada = await prisma.$transaction(
      async (tx) => {
        const cabecalho = await tx.compra.create({
          data: {
            tenantId: tenant.id,
            data: dataDoDia(compra.data),
            fornecedorId: compra.fornecedorId,
            observacao: compra.observacao,
            totalInformado: compra.totalInformado,
          },
          select: { id: true },
        });

        const resultados = await aplicarMovimentos(tx, movimentos, {
          tenantId: tenant.id,
          userTenantId: (req as ExtendedRequest).userTenantId,
        });

        await tx.compraItem.createMany({
          data: compra.itens.map((linha, indice) => ({
            compraId: cabecalho.id,
            insumoId: linha.insumoId,
            // Nome copiado: o insumo pode ser renomeado, e a nota de
            // novembro precisa continuar dizendo o que estava nela.
            nomeInsumo: porId.get(linha.insumoId)!.nome,
            quantidade: linha.quantidade,
            fatorConversao: linha.fatorConversao,
            custoTotal: linha.custoTotal,
            custoUnitario: custoUnitarioDaLinha(linha),
            validade: linha.validade ? dataDoDia(linha.validade) : null,
            loteId: resultados[indice].loteId,
          })),
        });

        /**
         * O CADASTRO APRENDE O PRECO, quando ainda nao tinha nenhum.
         *
         * Insumo cadastrado sem preco nao entra em conta nenhuma — some do
         * custo do produto, da precificacao, do valor em estoque — e a nota
         * que acaba de chegar diz exatamente quanto ele custa. Guardar isso
         * e o passo obvio que faltava.
         *
         * SO QUANDO NAO HA NADA GRAVADO. Preco informado a mao e uma
         * decisao de quem cadastrou (um valor negociado, uma referencia); a
         * compra nao a sobrescreve sem pedir. E o custo medio dos lotes,
         * esse continua vencendo os dois na hora de calcular: fato ganha de
         * estimativa.
         */
        const aprendidos = custoAprendidoPorInsumo(compra.itens);
        for (const [insumoId, custo] of aprendidos) {
          if (porId.get(insumoId)?.custoInformado !== null) continue;
          await tx.insumo.update({
            where: { id: insumoId },
            data: { custoInformado: custo },
          });
        }

        return cabecalho.id;
      },
      { timeout: TIMEOUT_MS, maxWait: 10_000 }
    );

    return res.status(201).json({
      id: criada,
      data: compra.data,
      itens: compra.itens.length,
      total: totalDaCompra(compra.itens).toString(),
      diferenca: diferencaDoTotal(compra.totalInformado, compra.itens)?.toString() ?? null,
    });
  } catch (e) {
    console.error("Erro ao registrar compra:", e);
    return res.status(500).json({ error: "Erro ao registrar a compra." });
  }
};

/**
 * As compras do período, da mais recente para a mais antiga.
 *
 * O total vem SOMADO AQUI e não no cliente: a lista existe para responder
 * "quanto gastei", e somar no navegador faria cada tela ter a sua versão da
 * conta.
 */
export const listarCompras = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) {
      return res.status(404).json({ error: "Estabelecimento não encontrado." });
    }

    const de = req.query.de;
    const ate = req.query.ate;
    const periodo: Prisma.CompraWhereInput = {};
    if (ehDiaValido(de) || ehDiaValido(ate)) {
      periodo.data = {
        ...(ehDiaValido(de) ? { gte: dataDoDia(de) } : {}),
        ...(ehDiaValido(ate) ? { lte: dataDoDia(ate) } : {}),
      };
    }

    const compras = await prisma.compra.findMany({
      where: { tenantId: tenant.id, ...periodo },
      orderBy: [{ data: "desc" }, { id: "desc" }],
      select: {
        id: true,
        data: true,
        observacao: true,
        totalInformado: true,
        fornecedor: { select: { id: true, nome: true } },
        itens: { select: { custoTotal: true } },
      },
    });

    return res.json(
      compras.map((c) => ({
        id: c.id,
        data: diaDeData(c.data),
        fornecedor: c.fornecedor,
        observacao: c.observacao,
        itens: c.itens.length,
        total: totalDaCompra(c.itens).toString(),
        totalInformado: c.totalInformado?.toString() ?? null,
        diferenca: diferencaDoTotal(c.totalInformado, c.itens)?.toString() ?? null,
      }))
    );
  } catch (e) {
    console.error("Erro ao listar compras:", e);
    return res.status(500).json({ error: "Erro ao listar as compras." });
  }
};

export const obterCompra = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) {
      return res.status(404).json({ error: "Estabelecimento não encontrado." });
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Compra inválida." });
    }

    // findFirst com tenantId, nunca findUnique por id: a compra de outro
    // estabelecimento tem de ser 404, e não um documento de dinheiro alheio.
    const compra = await prisma.compra.findFirst({
      where: { id, tenantId: tenant.id },
      select: {
        id: true,
        data: true,
        observacao: true,
        totalInformado: true,
        created_at: true,
        fornecedor: { select: { id: true, nome: true } },
        itens: {
          orderBy: { id: "asc" },
          select: {
            id: true,
            nomeInsumo: true,
            quantidade: true,
            fatorConversao: true,
            custoTotal: true,
            custoUnitario: true,
            validade: true,
            loteId: true,
            insumo: { select: { id: true, nome: true, unidadeBase: true } },
          },
        },
      },
    });
    if (!compra) return res.status(404).json({ error: "Compra não encontrada." });

    return res.json({
      id: compra.id,
      data: diaDeData(compra.data),
      registradaEm: compra.created_at.toISOString(),
      fornecedor: compra.fornecedor,
      observacao: compra.observacao,
      total: totalDaCompra(compra.itens).toString(),
      totalInformado: compra.totalInformado?.toString() ?? null,
      diferenca:
        diferencaDoTotal(compra.totalInformado, compra.itens)?.toString() ?? null,
      itens: compra.itens.map((i) => ({
        id: i.id,
        insumoId: i.insumo.id,
        // O nome da nota e o nome de hoje: iguais quase sempre, e quando
        // diferem é porque o insumo foi renomeado — os dois são verdade.
        nomeNaNota: i.nomeInsumo,
        nome: i.insumo.nome,
        unidadeBase: i.insumo.unidadeBase,
        quantidade: i.quantidade.toString(),
        fatorConversao: i.fatorConversao.toString(),
        quantidadeEmUnidadeBase: quantidadeEmUnidadeBase(i).toString(),
        custoTotal: i.custoTotal.toString(),
        custoUnitario: i.custoUnitario.toString(),
        validade: i.validade ? diaDeData(i.validade) : null,
        loteId: i.loteId,
      })),
    });
  } catch (e) {
    console.error("Erro ao obter compra:", e);
    return res.status(500).json({ error: "Erro ao carregar a compra." });
  }
};
