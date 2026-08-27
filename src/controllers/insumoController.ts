import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

/**
 * Unidades base do sistema. Deliberadamente pequeno: massa, volume e
 * contagem. `kg` e `L` não entram — a conversão acontece na ENTRADA
 * (2 caixas x 10.000 g), e o razão vive sempre na unidade base.
 */
export const UNIDADES_VALIDAS = ["g", "ml", "un"] as const;

export function validarUnidade(u: string): boolean {
  return (UNIDADES_VALIDAS as readonly string[]).includes(u);
}

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

export const listarInsumos = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    // Deriva custoMedio de lotes com quantidade positiva, excluindo lotes virtuais.
    // Apenas lotes com quantidade > 0 participam da média ponderada,
    // e o lote virtual (semOrigem: true) é excluído independentemente do sinal.
    // Se nenhum lote se qualificar, custoMedio é "0".
    const insumos = await prisma.$queryRaw<
      Array<{
        id: number;
        nome: string;
        unidadeBase: string;
        ativo: boolean;
        estoqueMinimo: Prisma.Decimal;
        tipo: string;
        codigo: string | null;
        quantidade: Prisma.Decimal;
        custoMedio: Prisma.Decimal;
      }>
    >`
      SELECT
        i.id,
        i.nome,
        i."unidadeBase",
        i.ativo,
        i."estoqueMinimo",
        i.tipo,
        i.codigo,
        COALESCE(s.quantidade, 0) AS quantidade,
        CASE WHEN COALESCE(SUM(l.quantidade), 0) > 0
             THEN (SUM(l.quantidade * l."custoUnitario") / SUM(l.quantidade))::numeric(18,6)
             ELSE 0 END AS "custoMedio"
      FROM "Insumo" i
      LEFT JOIN "Stock" s ON s."insumoId" = i.id
      LEFT JOIN "StockLote" l ON l."insumoId" = i.id AND l.quantidade > 0 AND l."semOrigem" = false
      WHERE i."tenantId" = ${tenant.id}
      GROUP BY i.id, i.nome, i."unidadeBase", i.ativo, i."estoqueMinimo", i.tipo, i.codigo, s.quantidade
      ORDER BY i.nome ASC
    `;

    return res.json(
      insumos.map((i) => ({
        id: i.id,
        nome: i.nome,
        unidadeBase: i.unidadeBase,
        ativo: i.ativo,
        estoqueMinimo: i.estoqueMinimo.toString(),
        tipo: i.tipo,
        codigo: i.codigo,
        quantidade: i.quantidade.toString(),
        custoMedio: i.custoMedio.toString(),
      }))
    );
  } catch (e) {
    console.error("Erro ao listar insumos:", e);
    return res.status(500).json({ error: "Erro ao listar insumos." });
  }
};

export const criarInsumo = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const { nome, unidadeBase, estoqueMinimo } = req.body as {
      nome?: string;
      unidadeBase?: string;
      estoqueMinimo?: string;
    };

    if (!nome?.trim())
      return res.status(400).json({ error: "Nome é obrigatório." });
    if (!unidadeBase || !validarUnidade(unidadeBase)) {
      return res.status(400).json({
        error: `unidadeBase deve ser uma de: ${UNIDADES_VALIDAS.join(", ")}`,
      });
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    try {
      const insumo = await prisma.insumo.create({
        data: {
          tenantId: tenant.id,
          nome: nome.trim(),
          unidadeBase,
          estoqueMinimo: new Prisma.Decimal(estoqueMinimo ?? 0),
        },
      });
      return res.status(201).json({
        ...insumo,
        estoqueMinimo: insumo.estoqueMinimo.toString(),
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002"
      ) {
        return res
          .status(409)
          .json({ error: "Já existe um insumo com esse nome." });
      }
      console.error("Erro ao criar insumo:", e);
      return res.status(500).json({ error: "Erro ao criar insumo." });
    }
  } catch (e) {
    console.error("Erro ao criar insumo:", e);
    return res.status(500).json({ error: "Erro ao criar insumo." });
  }
};

export const atualizarInsumo = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, id } = req.params;
    const { nome, estoqueMinimo, ativo } = req.body as {
      nome?: string;
      estoqueMinimo?: string;
      ativo?: boolean;
    };

    // unidadeBase NÃO é editável: trocá-la reinterpretaria todo o histórico
    // do razão de uma vez (500 "g" viram 500 "un").
    if ("unidadeBase" in req.body) {
      return res.status(400).json({
        error: "unidadeBase não pode ser alterada após a criação.",
      });
    }

    if (nome !== undefined && !nome.trim()) {
      return res.status(400).json({ error: "Nome é obrigatório." });
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    const insumo = await prisma.insumo.findFirst({
      where: { id: Number(id), tenantId: tenant.id },
    });
    if (!insumo)
      return res.status(404).json({ error: "Insumo não encontrado." });

    const atualizado = await prisma.insumo.update({
      where: { id: insumo.id },
      data: {
        ...(nome !== undefined ? { nome: nome.trim() } : {}),
        ...(estoqueMinimo !== undefined
          ? { estoqueMinimo: new Prisma.Decimal(estoqueMinimo) }
          : {}),
        ...(ativo !== undefined ? { ativo } : {}),
      },
    });
    return res.json({
      ...atualizado,
      estoqueMinimo: atualizado.estoqueMinimo.toString(),
    });
  } catch (e) {
    console.error("Erro ao atualizar insumo:", e);
    return res.status(500).json({ error: "Erro ao atualizar insumo." });
  }
};
