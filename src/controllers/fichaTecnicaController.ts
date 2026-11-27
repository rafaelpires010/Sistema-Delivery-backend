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

    // DÍVIDA (revisão anterior): `aplicarMovimentos` não checa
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

type UsoDoInsumo = {
  tipo: "PRODUTO" | "INSUMO";
  id: number;
  nome: string;
  quantidade: string;
  ativo: boolean;
};

/**
 * Busca reversa: em que receitas este insumo entra.
 *
 * Uso DIRETO apenas. Se A entra em B e B entra no produto C, a lista de A
 * traz B e nao C — transitivo exigiria explodir a arvore e a coluna
 * "quantidade" deixaria de ter um significado unico (quantidade por que?).
 * Quem quiser seguir a cadeia clica no insumo produzido.
 */
export const obterUsoDoInsumo = async (req: Request, res: Response) => {
  try {
  const { tenantSlug, insumoId } = req.params;

  const iid = Number(insumoId);
  if (!Number.isInteger(iid)) {
    return res.status(400).json({ error: "insumoId inválido." });
  }

  const tenant = await tenantPorSlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

  // Existencia do insumo e checada a parte, e nao inferida de "a busca nao
  // achou item nenhum": um insumo real que nao entra em receita nenhuma tem
  // de responder 200 com lista vazia, nao 404.
  const insumoAlvo = await prisma.insumo.findFirst({
    where: { id: iid, tenantId: tenant.id },
  });
  if (!insumoAlvo) return res.status(404).json({ error: "Insumo não encontrado." });

  const itens = await prisma.fichaTecnicaItem.findMany({
    where: {
      insumoId: iid,
      // Escopar pelo tenant DONO DA FICHA, nao pelo do insumo: uma ficha de
      // outro estabelecimento pode apontar para este insumo, e o teste
      // "nao vaza a receita de outro tenant" prova que sem isto ela aparece.
      ficha: { tenantId: tenant.id },
    },
    include: { ficha: { include: { product: true, insumo: true } } },
  });

  const usos = itens.flatMap((item): UsoDoInsumo[] => {
    const { product, insumo } = item.ficha;
    // Uma ficha tem exatamente um dono (produto OU insumo). O `flatMap` com
    // lista vazia cobre a ficha orfa que o ON DELETE SET NULL da migration
    // ainda permite criar (pendencia 3.7): melhor omitir a linha do que
    // renderizar um dono nulo.
    if (product) {
      return [{
        tipo: "PRODUTO" as const,
        id: product.id,
        nome: product.nome,
        quantidade: item.quantidade.toString(),
        ativo: product.ativo,
      }];
    }
    if (insumo) {
      return [{
        tipo: "INSUMO" as const,
        id: insumo.id,
        nome: insumo.nome,
        quantidade: item.quantidade.toString(),
        ativo: insumo.ativo,
      }];
    }
    return [];
  });

  return res.json({ usos });
  } catch (e) {
    // Mesmo fallback dos outros handlers deste arquivo. Sem ele, uma falha
    // inesperada do Prisma vira promise rejeitada sem dono no Express 4.
    console.error("Erro ao obter uso do insumo:", e);
    return res.status(500).json({ error: "Erro ao obter uso do insumo." });
  }
};

/**
 * Espelho de `obterFicha` para insumo produzido.
 *
 * A ausencia deste GET era a causa de tres limitacoes no painel: o aviso de
 * "salvar substitui a receita as cegas", a impossibilidade de prever o
 * consumo de uma fabricacao, e so descobrir que falta receita DEPOIS de
 * submeter a producao.
 */
export const obterFichaDeInsumo = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, insumoId } = req.params;

    const iid = Number(insumoId);
    if (!Number.isInteger(iid)) {
      return res.status(400).json({ error: "insumoId inválido." });
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const insumo = await prisma.insumo.findFirst({
      where: { id: iid, tenantId: tenant.id },
    });
    if (!insumo) return res.status(404).json({ error: "Insumo não encontrado." });

    // O filtro por tenant NA FICHA e separado do filtro no insumo: uma ficha
    // de outro tenant pode apontar para este insumo, e o teste "nao vaza a
    // receita quando a ficha pertence a outro tenant" prova que sem ele a
    // receita alheia aparece.
    const ficha = await prisma.fichaTecnica.findFirst({
      where: { tenantId: tenant.id, insumoId: iid },
      include: { itens: { include: { insumo: true } } },
    });

    // Insumo sem receita nao e erro: e a resposta "nao da para produzir este
    // aqui". Espelha `obterFicha`, que devolve itens vazios do mesmo jeito.
    // O rendimento default 1 acompanha o default da coluna no schema.
    if (!ficha) return res.json({ insumoId: iid, rendimento: "1", itens: [] });

    return res.json({
      insumoId: ficha.insumoId,
      rendimento: ficha.rendimento.toString(),
      itens: ficha.itens.map((i) => ({
        insumoId: i.insumoId,
        nome: i.insumo.nome,
        unidadeBase: i.insumo.unidadeBase,
        quantidade: i.quantidade.toString(),
      })),
    });
  } catch (e) {
    console.error("Erro ao obter ficha de insumo:", e);
    return res.status(500).json({ error: "Erro ao obter ficha de insumo." });
  }
};

/**
 * Catalogo das receitas que existem, para COPIAR de uma para outra.
 *
 * Produtos parecidos tem receitas quase iguais — dois cheddar que diferem
 * numa fatia de bacon. Remontar a segunda do zero e trabalho repetido que
 * ainda erra: esquece-se um insumo, digita-se 90 onde era 120.
 *
 * SO DEVOLVE O QUE VALE COPIAR
 *
 * Ficha sem item nenhum fica de fora. Ela existe no banco (foi salva e
 * esvaziada depois), mas oferece-la na lista seria um caminho que termina em
 * nada: a pessoa escolhe, espera, e o rascunho continua vazio.
 *
 * O numero de itens vem junto porque e o que distingue duas receitas de nomes
 * parecidos na hora de escolher.
 */
export const listarFichas = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Tenant não encontrado." });

    const fichas = await prisma.fichaTecnica.findMany({
      where: { tenantId: tenant.id },
      include: {
        product: { select: { id: true, nome: true, category: { select: { nome: true } } } },
        insumo: { select: { id: true, nome: true, unidadeBase: true } },
        _count: { select: { itens: true } },
      },
    });

    const linhas = fichas
      .filter((f) => f._count.itens > 0)
      .map((f) =>
        f.product
          ? {
              tipo: "PRODUTO" as const,
              alvoId: f.product.id,
              nome: f.product.nome,
              contexto: f.product.category?.nome ?? null,
              itens: f._count.itens,
              rendimento: f.rendimento.toString(),
            }
          : f.insumo
            ? {
                tipo: "INSUMO" as const,
                alvoId: f.insumo.id,
                nome: f.insumo.nome,
                contexto: f.insumo.unidadeBase,
                itens: f._count.itens,
                rendimento: f.rendimento.toString(),
              }
            : null
      )
      .filter((l): l is NonNullable<typeof l> => l !== null)
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

    return res.json(linhas);
  } catch (e) {
    console.error("Erro ao listar fichas:", e);
    return res.status(500).json({ error: "Erro ao listar as receitas." });
  }
};
