import { Request, Response } from "express";
import { Prisma, StatusFornecedor } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { normalizarTexto } from "../lib/normalizarTexto";

/**
 * Tipos de fornecedor. String validada em codigo, nao enum de banco —
 * mesmo padrao de UNIDADES_VALIDAS em insumoController. Mudar esta lista
 * nao exige migration.
 */
export const TIPOS_FORNECEDOR = [
  "Distribuidor",
  "Produtor",
  "Atacadista",
  "Importador",
  "Serviços",
] as const;

const STATUS_VALIDOS = Object.values(StatusFornecedor) as string[];

/** Colunas devolvidas ao cliente. Sem tenantId, sem timestamps. */
const CAMPOS_CURADOS = {
  id: true,
  codigo: true,
  nome: true,
  cnpj: true,
  tipo: true,
  categoria: true,
  status: true,
  pessoaContato: true,
  email: true,
  telefone: true,
  endereco: true,
  cidade: true,
  uf: true,
  condicoesPagamento: true,
  fornecedorDesde: true,
  observacoes: true,
} as const;

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

type Curado = Prisma.FornecedorGetPayload<{ select: typeof CAMPOS_CURADOS }>;

function serializar(f: Curado, insumosCount: number) {
  return {
    ...f,
    // Data como YYYY-MM-DD: o campo e uma data de calendario, nao um
    // instante, e devolver ISO completo faria o <input type="date"> do
    // formulario receber algo que ele nao aceita.
    fornecedorDesde: f.fornecedorDesde
      ? f.fornecedorDesde.toISOString().slice(0, 10)
      : null,
    insumosCount,
  };
}

type Validado = {
  nome: string;
  pessoaContato: string;
  email: string;
  telefone: string;
  tipo: string;
  categoria: string | null;
  status: StatusFornecedor;
  codigo: string | null;
  cnpj: string | null;
  endereco: string | null;
  cidade: string | null;
  uf: string | null;
  condicoesPagamento: string | null;
  fornecedorDesde: Date | null;
  observacoes: string | null;
};

/**
 * Valida o corpo. A validacao do formulario e conveniencia de UX; esta e a
 * que vale, porque a API e alcancavel sem passar pela tela.
 *
 * `parcial` liga o modo PUT, onde campo ausente significa "nao mexer" em
 * vez de "apagar".
 */
function validarCorpo(
  body: any,
  parcial: boolean
): { ok: true; dados: Partial<Validado> } | { ok: false; erro: string } {
  const dados: any = {};
  const corpo = body ?? {};

  for (const campo of [
    "nome",
    "pessoaContato",
    "email",
    "telefone",
  ] as const) {
    if (corpo[campo] === undefined) {
      if (parcial) continue;
      return { ok: false, erro: `${campo} é obrigatório.` };
    }
    const valor = normalizarTexto(String(corpo[campo]));
    if (valor === null) return { ok: false, erro: `${campo} é obrigatório.` };
    dados[campo] = valor;
  }

  if (
    dados.email !== undefined &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dados.email)
  ) {
    return { ok: false, erro: "email inválido." };
  }

  if (corpo.tipo === undefined) {
    if (!parcial) return { ok: false, erro: "tipo é obrigatório." };
  } else {
    const tipo = normalizarTexto(String(corpo.tipo));
    if (tipo === null || !(TIPOS_FORNECEDOR as readonly string[]).includes(tipo)) {
      return {
        ok: false,
        erro: `tipo deve ser um de: ${TIPOS_FORNECEDOR.join(", ")}.`,
      };
    }
    dados.tipo = tipo;
  }

  if (corpo.status !== undefined) {
    const status = String(corpo.status);
    if (!STATUS_VALIDOS.includes(status)) {
      return {
        ok: false,
        erro: `status deve ser um de: ${STATUS_VALIDOS.join(", ")}.`,
      };
    }
    dados.status = status as StatusFornecedor;
  }

  if (corpo.uf !== undefined) {
    const uf = normalizarTexto(corpo.uf === null ? null : String(corpo.uf));
    if (uf !== null && !/^[A-Za-z]{2}$/.test(uf)) {
      return { ok: false, erro: "uf deve ter exatamente 2 letras." };
    }
    dados.uf = uf === null ? null : uf.toUpperCase();
  }

  if (corpo.fornecedorDesde !== undefined) {
    const bruto = normalizarTexto(
      corpo.fornecedorDesde === null ? null : String(corpo.fornecedorDesde)
    );
    if (bruto === null) {
      dados.fornecedorDesde = null;
    } else {
      // Pendencia §4.8: data sem validacao vira Invalid Date e estoura 500
      // mais adiante, no driver. Barrar aqui devolve 400 com motivo.
      const data = new Date(bruto);
      if (Number.isNaN(data.getTime())) {
        return { ok: false, erro: "fornecedorDesde inválida. Use YYYY-MM-DD." };
      }
      dados.fornecedorDesde = data;
    }
  }

  for (const campo of [
    "codigo",
    "cnpj",
    "categoria",
    "endereco",
    "cidade",
    "condicoesPagamento",
    "observacoes",
  ] as const) {
    if (corpo[campo] !== undefined) {
      dados[campo] = normalizarTexto(
        corpo[campo] === null ? null : String(corpo[campo])
      );
    }
  }

  return { ok: true, dados };
}

/** P2002 nomeia o campo que colidiu em vez de devolver 500. */
function erroDeColisao(e: unknown): string | null {
  if (
    e instanceof Prisma.PrismaClientKnownRequestError &&
    e.code === "P2002"
  ) {
    const alvo = (e.meta?.target as string[] | undefined) ?? [];
    if (alvo.includes("nome")) return "Já existe um fornecedor com este nome.";
    if (alvo.includes("codigo")) return "Já existe um fornecedor com este código.";
    if (alvo.includes("cnpj")) return "Já existe um fornecedor com este CNPJ.";
    return "Fornecedor duplicado.";
  }
  return null;
}

export const listarFornecedores = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    const fornecedores = await prisma.fornecedor.findMany({
      where: { tenantId: tenant.id },
      select: { ...CAMPOS_CURADOS, _count: { select: { insumosPadrao: true } } },
      orderBy: { nome: "asc" },
    });

    return res.json(
      fornecedores.map(({ _count, ...f }) => serializar(f, _count.insumosPadrao))
    );
  } catch (e) {
    console.error("Erro ao listar fornecedores:", e);
    return res.status(500).json({ error: "Erro ao listar fornecedores." });
  }
};

export const criarFornecedor = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    const validado = validarCorpo(req.body, false);
    if (!validado.ok) return res.status(400).json({ error: validado.erro });

    const criado = await prisma.fornecedor.create({
      data: { ...(validado.dados as Validado), tenantId: tenant.id },
      select: CAMPOS_CURADOS,
    });

    // Recem-criado nao tem insumo apontando para ele: 0 sem consultar.
    return res.status(201).json(serializar(criado, 0));
  } catch (e) {
    const colisao = erroDeColisao(e);
    if (colisao) return res.status(409).json({ error: colisao });
    console.error("Erro ao criar fornecedor:", e);
    return res.status(500).json({ error: "Erro ao criar fornecedor." });
  }
};

/**
 * Id de path malformado -> 400, sempre, neste controller.
 *
 * A pendencia §4.3 registra que hoje o mesmo erro deriva em 400
 * (fichaTecnicaController), 404 (movimentoController) e 500
 * (insumoController). Nao cabe a esta spec unificar os tres, mas cabe nao
 * acrescentar uma quarta variacao.
 */
function parseId(bruto: string): number | null {
  const n = Number(bruto);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export const atualizarFornecedor = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "id inválido." });

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    // Escopo por tenant ANTES do update: sem isto, um id de outro tenant
    // seria atualizado normalmente, porque `update` casa so pela PK.
    const existe = await prisma.fornecedor.findFirst({
      where: { id, tenantId: tenant.id },
      select: { id: true },
    });
    if (!existe)
      return res.status(404).json({ error: "Fornecedor não encontrado." });

    const validado = validarCorpo(req.body, true);
    if (!validado.ok) return res.status(400).json({ error: validado.erro });

    const atualizado = await prisma.fornecedor.update({
      where: { id },
      data: validado.dados,
      select: { ...CAMPOS_CURADOS, _count: { select: { insumosPadrao: true } } },
    });

    const { _count, ...f } = atualizado;
    return res.json(serializar(f, _count.insumosPadrao));
  } catch (e) {
    const colisao = erroDeColisao(e);
    if (colisao) return res.status(409).json({ error: colisao });
    console.error("Erro ao atualizar fornecedor:", e);
    return res.status(500).json({ error: "Erro ao atualizar fornecedor." });
  }
};

/**
 * Exclui so quem nao tem historico.
 *
 * A checagem e explicita, nao um catch do erro de FK: o ON DELETE RESTRICT
 * do banco e a rede de seguranca, e a mensagem util e responsabilidade da
 * aplicacao. Fornecedor com lote so pode ser INATIVADO — e o que a tela
 * oferece no lugar da exclusao, em vez de um botao que o banco vai negar.
 */
export const excluirFornecedor = async (req: Request, res: Response) => {
  try {
    const { tenantSlug } = req.params;
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "id inválido." });

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    const fornecedor = await prisma.fornecedor.findFirst({
      where: { id, tenantId: tenant.id },
      select: {
        id: true,
        _count: { select: { lotes: true, insumosPadrao: true } },
      },
    });
    if (!fornecedor)
      return res.status(404).json({ error: "Fornecedor não encontrado." });

    if (fornecedor._count.lotes > 0) {
      return res.status(409).json({
        error:
          "Este fornecedor tem histórico de compras e não pode ser excluído. " +
          "Inative-o para parar de usá-lo.",
        lotesCount: fornecedor._count.lotes,
        insumosCount: fornecedor._count.insumosPadrao,
      });
    }

    await prisma.fornecedor.delete({ where: { id } });
    // 200 com corpo, nao 204: o helper `requisitar` do frontend chama
    // resposta.json() em toda resposta ok, e um corpo vazio estouraria ali.
    return res.json({ ok: true });
  } catch (e) {
    console.error("Erro ao excluir fornecedor:", e);
    return res.status(500).json({ error: "Erro ao excluir fornecedor." });
  }
};
