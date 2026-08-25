import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { detectarCiclo } from "../services/estoque/detectarCiclo";

type ItemBody = { insumoId: number; quantidade: string };

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

/** `null` se `valor` não representar um decimal finito válido. */
function parseDecimal(valor: string): Prisma.Decimal | null {
  try {
    const d = new Prisma.Decimal(valor);
    if (!d.isFinite()) return null;
    return d;
  } catch {
    return null;
  }
}

export const obterFicha = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, productId } = req.params;
    const pid = Number(productId);
    if (!Number.isInteger(pid)) {
      return res.status(400).json({ error: "productId inválido." });
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    const ficha = await prisma.fichaTecnica.findFirst({
      where: { tenantId: tenant.id, productId: pid },
      include: { itens: { include: { insumo: true } } },
    });
    if (!ficha) return res.json({ productId: pid, itens: [] });

    return res.json({
      productId: ficha.productId,
      rendimento: ficha.rendimento.toString(),
      itens: ficha.itens.map((i) => ({
        insumoId: i.insumoId,
        nome: i.insumo.nome,
        unidadeBase: i.insumo.unidadeBase,
        quantidade: i.quantidade.toString(),
      })),
    });
  } catch (e) {
    console.error("Erro ao obter ficha técnica:", e);
    return res.status(500).json({ error: "Erro ao obter ficha técnica." });
  }
};

export const salvarFicha = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, productId } = req.params;
    const { itens } = req.body as { itens?: ItemBody[] };

    if (!Array.isArray(itens)) {
      return res.status(400).json({ error: "itens deve ser uma lista." });
    }
    for (const i of itens) {
      if (!i || !Number.isInteger(i.insumoId)) {
        return res.status(400).json({ error: "insumoId inválido." });
      }
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    const produto = await prisma.product.findFirst({
      where: { id: Number(productId), id_tenant: tenant.id },
    });
    if (!produto)
      return res.status(404).json({ error: "Produto não encontrado." });

    // DÍVIDA (revisão anterior): `aplicarMovimentos` (Task 5) não checa
    // tenant — é primitiva de baixo nível, por design. Este é o caminho
    // pelo qual um insumoId de outro tenant entraria numa ficha: se
    // entrasse, a venda de um tenant baixaria o estoque de outro. Todo
    // insumoId referenciado precisa pertencer a ESTE tenant.
    const ids = itens.map((i) => i.insumoId);
    const encontrados = await prisma.insumo.findMany({
      where: { id: { in: ids }, tenantId: tenant.id },
      select: { id: true },
    });
    if (encontrados.length !== new Set(ids).size) {
      return res
        .status(400)
        .json({ error: "Insumo inexistente ou de outro tenant." });
    }

    const quantidades = new Map<number, Prisma.Decimal>();
    for (const i of itens) {
      const q = parseDecimal(i.quantidade);
      if (!q || q.lessThanOrEqualTo(0)) {
        return res
          .status(400)
          .json({ error: "Quantidade deve ser maior que zero." });
      }
      quantidades.set(i.insumoId, q);
    }

    // Ficha de PRODUTO descreve o consumo de UMA unidade vendida.
    // rendimento != 1 criaria consumo fracionário na venda e ambiguidade
    // de arredondamento — por isso nunca é lido do corpo da requisição
    // aqui, sempre fixo em 1.
    const rendimento = new Prisma.Decimal(1);

    await prisma.$transaction(async (tx) => {
      const ficha = await tx.fichaTecnica.upsert({
        where: { productId: produto.id },
        // DÍVIDA (revisão anterior): o modelo `FichaTecnica` não tem CHECK
        // no banco impedindo productId e insumoId preenchidos ao mesmo
        // tempo. A ficha de produto grava sempre `productId` com
        // `insumoId` explicitamente nulo — nunca os dois.
        create: {
          tenantId: tenant.id,
          productId: produto.id,
          insumoId: null,
          rendimento,
        },
        update: { rendimento },
      });
      await tx.fichaTecnicaItem.deleteMany({ where: { fichaId: ficha.id } });
      if (itens.length > 0) {
        await tx.fichaTecnicaItem.createMany({
          data: itens.map((i) => ({
            fichaId: ficha.id,
            insumoId: i.insumoId,
            quantidade: quantidades.get(i.insumoId)!,
          })),
        });
      }
    });

    return res.json({ ok: true });
  } catch (e) {
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === "P2002"
    ) {
      return res.status(409).json({ error: "Insumo duplicado na ficha." });
    }
    console.error("Erro ao salvar ficha técnica:", e);
    return res.status(500).json({ error: "Erro ao salvar ficha técnica." });
  }
};

/**
 * Ficha de insumo produzido (produção interna). Diferente da ficha de
 * produto: aqui `rendimento` importa (é quanto a receita rende) e o
 * ciclo de dependência entre insumos precisa ser checado.
 */
export const salvarFichaDeInsumo = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, insumoId } = req.params;
    const { itens, rendimento } = req.body as {
      itens?: ItemBody[];
      rendimento?: string;
    };

    if (!Array.isArray(itens) || itens.length === 0) {
      return res.status(400).json({ error: "itens é obrigatório." });
    }
    for (const i of itens) {
      if (!i || !Number.isInteger(i.insumoId)) {
        return res.status(400).json({ error: "insumoId inválido." });
      }
    }

    const rend = parseDecimal(rendimento ?? "1");
    if (!rend || rend.lessThanOrEqualTo(0)) {
      return res
        .status(400)
        .json({ error: "rendimento deve ser maior que zero." });
    }

    const alvo = Number(insumoId);
    if (!Number.isInteger(alvo)) {
      return res.status(400).json({ error: "insumoId inválido." });
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    // DÍVIDA (revisão anterior): mesmo risco de `salvarFicha` — o insumo
    // alvo (dono da ficha) e todo insumoId consumido precisam pertencer
    // a ESTE tenant. Sem isso, uma ficha de insumo poderia referenciar
    // (ou até ser) um insumo de outro tenant.
    const idsRelevantes = [alvo, ...itens.map((i) => i.insumoId)];
    const encontrados = await prisma.insumo.findMany({
      where: { id: { in: idsRelevantes }, tenantId: tenant.id },
      select: { id: true },
    });
    if (encontrados.length !== new Set(idsRelevantes).size) {
      return res
        .status(400)
        .json({ error: "Insumo inexistente ou de outro tenant." });
    }

    const quantidades = new Map<number, Prisma.Decimal>();
    for (const i of itens) {
      const q = parseDecimal(i.quantidade);
      if (!q || q.lessThanOrEqualTo(0)) {
        return res
          .status(400)
          .json({ error: "Quantidade deve ser maior que zero." });
      }
      quantidades.set(i.insumoId, q);
    }

    // Monta o grafo de dependência entre insumos produzidos do tenant
    // para checar se a ficha nova fecharia um ciclo. A autorreferência
    // direta (alvo consumindo a si mesmo) também é pega aqui: basta
    // `alvo` aparecer entre os itens consumidos.
    const fichasDeInsumo = await prisma.fichaTecnica.findMany({
      where: { tenantId: tenant.id, insumoId: { not: null } },
      include: { itens: { select: { insumoId: true } } },
    });
    const grafo = new Map<number, number[]>(
      fichasDeInsumo.map((f) => [f.insumoId!, f.itens.map((i) => i.insumoId)])
    );

    if (detectarCiclo(alvo, itens.map((i) => i.insumoId), grafo)) {
      return res.status(400).json({
        error: "Ficha criaria dependência circular entre insumos.",
      });
    }

    await prisma.$transaction(async (tx) => {
      const ficha = await tx.fichaTecnica.upsert({
        where: { insumoId: alvo },
        // DÍVIDA (revisão anterior): a ficha de insumo grava sempre
        // `insumoId` com `productId` explicitamente nulo — nunca os dois,
        // espelhando o mesmo cuidado de `salvarFicha`.
        create: {
          tenantId: tenant.id,
          insumoId: alvo,
          productId: null,
          rendimento: rend,
        },
        update: { rendimento: rend },
      });
      await tx.fichaTecnicaItem.deleteMany({ where: { fichaId: ficha.id } });
      await tx.fichaTecnicaItem.createMany({
        data: itens.map((i) => ({
          fichaId: ficha.id,
          insumoId: i.insumoId,
          quantidade: quantidades.get(i.insumoId)!,
        })),
      });
    });

    return res.json({ ok: true });
  } catch (e) {
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === "P2002"
    ) {
      return res.status(409).json({ error: "Insumo duplicado na ficha." });
    }
    console.error("Erro ao salvar ficha de insumo:", e);
    return res.status(500).json({ error: "Erro ao salvar ficha de insumo." });
  }
};
