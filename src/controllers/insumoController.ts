import { Request, Response } from "express";
import { Prisma, TipoInsumo } from "@prisma/client";
import { prisma } from "../lib/prisma";
// Extraida para lib/ ao ganhar o terceiro consumidor (codigo e cnpj de
// Fornecedor). O alias mantem os call sites deste arquivo inalterados.
import { normalizarTexto as normalizarCodigo } from "../lib/normalizarTexto";

/**
 * Unidades base do sistema. Deliberadamente pequeno: massa, volume e
 * contagem. `kg` e `L` não entram — a conversão acontece na ENTRADA
 * (2 caixas x 10.000 g), e o razão vive sempre na unidade base.
 */
export const UNIDADES_VALIDAS = ["g", "ml", "un"] as const;

export function validarUnidade(u: string): boolean {
  return (UNIDADES_VALIDAS as readonly string[]).includes(u);
}

/**
 * Classificação do insumo: matéria-prima, produzido internamente (ficha
 * técnica própria) ou revenda (comprado pronto, ex.: refrigerantes).
 */
export const TIPOS_VALIDOS = Object.values(TipoInsumo);

/** Nome de categoria mais longo que isto e outra coisa, nao uma categoria. */
export const MAX_CATEGORIA = 30;

/**
 * Le a categoria do corpo. Tres respostas distintas:
 *   `undefined`/vazio -> sem categoria (e isso e um estado legitimo);
 *   string            -> o nome, aparado e com espacos colapsados;
 *   recusa            -> longa demais ou com caractere de controle.
 */
export function lerCategoria(
  bruto: unknown
): { ok: true; valor: string | null } | { ok: false; erro: string } {
  if (bruto === null || bruto === undefined) return { ok: true, valor: null };
  if (typeof bruto !== "string") {
    return { ok: false, erro: "categoria deve ser um texto." };
  }
  // Espacos colapsados: "Carnes  frias" e "Carnes frias" sao a mesma
  // categoria digitada com um dedo mais pesado, e separa-las em duas e o
  // comeco do fim do agrupamento.
  const texto = bruto.trim().replace(/\s+/g, " ");
  if (texto === "") return { ok: true, valor: null };
  if (texto.length > MAX_CATEGORIA) {
    return {
      ok: false,
      erro: `A categoria deve ter no maximo ${MAX_CATEGORIA} caracteres.`,
    };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(texto)) {
    return { ok: false, erro: "A categoria tem caractere invalido." };
  }
  return { ok: true, valor: texto };
}

/**
 * Como se compara dois nomes de categoria: sem acento, sem caixa.
 *
 * "carnes", "Carnes" e "CARNES" sao a mesma coisa para quem le a tela, e
 * tres grupos de um item cada para quem agrupa por igualdade exata.
 */
export function chaveDaCategoria(nome: string): string {
  return nome
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/**
 * A GRAFIA QUE JA EXISTE VENCE A RECEM-DIGITADA.
 *
 * Quem digita "carnes" numa loja que ja tem "Carnes" esta se referindo a
 * mesma categoria — e gravar as duas criaria dois grupos que a tela mostra
 * lado a lado como se fossem coisas diferentes. A primeira grafia e a que
 * fica; a segunda e tratada como o mesmo nome escrito as pressas.
 */
export function reusarGrafia(
  nome: string,
  existentes: readonly (string | null)[]
): string {
  const chave = chaveDaCategoria(nome);
  const igual = existentes.find(
    (e): e is string => e !== null && chaveDaCategoria(e) === chave
  );
  return igual ?? nome;
}

export function validarTipo(t: string): t is TipoInsumo {
  return (TIPOS_VALIDOS as readonly string[]).includes(t);
}

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug } });
}

/**
 * Valida o fornecedor padrao contra o tenant.
 *
 * E PREFERENCIA, nao fato: so pre-preenche o formulario de entrada por
 * compra. O fato de quem forneceu cada remessa mora em
 * StockLote.fornecedorId e nao passa por aqui.
 *
 * 400 e nao 403 quando o id e de outro tenant: e dado invalido no corpo,
 * nao falta de acesso do chamador.
 */
async function resolverFornecedorPadrao(
  valor: unknown,
  tenantId: number
): Promise<{ ok: true; id: number | null } | { ok: false; erro: string }> {
  if (valor === null) return { ok: true, id: null };
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, erro: "fornecedorPadraoId inválido." };
  }
  const fornecedor = await prisma.fornecedor.findFirst({
    where: { id, tenantId },
    select: { id: true },
  });
  if (!fornecedor) {
    return {
      ok: false,
      erro: "Fornecedor não encontrado neste estabelecimento.",
    };
  }
  return { ok: true, id: fornecedor.id };
}

/**
 * `null` explicito apaga o padrao; ausente nao mexe; numero <= 0 e invalido.
 * A distincao entre "nao informado" (null) e 1 importa: 1 afirma "compro na
 * unidade base", null nao afirma nada.
 */
function resolverFatorPadrao(
  valor: unknown
): { ok: true; valor: Prisma.Decimal | null } | { ok: false; erro: string } {
  if (valor === null || valor === "") return { ok: true, valor: null };
  const texto = String(valor).trim();
  if (!/^\d+(\.\d+)?$/.test(texto)) {
    return { ok: false, erro: "fatorConversaoPadrao deve ser um número positivo." };
  }
  const d = new Prisma.Decimal(texto);
  if (d.lessThanOrEqualTo(0)) {
    return { ok: false, erro: "fatorConversaoPadrao deve ser maior que zero." };
  }
  return { ok: true, valor: d };
}

/** Texto curto e aparado; vazio vira `null`, que e "nao informado". */
function nomeDaEmbalagem(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim().slice(0, 30);
  return texto === "" ? null : texto;
}

/**
 * Preco de custo informado a mao. `null` explicito apaga; ausente nao mexe.
 *
 * Zero e recusado de proposito: um insumo que sai de graca nao existe, e um
 * zero gravado aqui faria o custo do produto parecer menor do que e. Quem
 * quer "nao sei" deixa o campo vazio, que grava `null` — e `null` o sistema
 * inteiro ja sabe tratar como desconhecido.
 */
function resolverCustoInformado(
  valor: unknown
): { ok: true; valor: Prisma.Decimal | null } | { ok: false; erro: string } {
  if (valor === null || valor === "" || valor === undefined) {
    return { ok: true, valor: null };
  }
  const texto = String(valor).trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(texto)) {
    return { ok: false, erro: "O preço de custo deve ser um número positivo." };
  }
  const d = new Prisma.Decimal(texto);
  if (d.lessThanOrEqualTo(0)) {
    return {
      ok: false,
      erro: "O preço de custo deve ser maior que zero. Deixe vazio se não souber.",
    };
  }
  return { ok: true, valor: d };
}

/**
 * Equivalencia de consumo: "1 fatia = 25 g".
 *
 * Os dois campos andam JUNTOS. Um nome sem quantidade nao converte nada, e
 * uma quantidade sem nome nao tem como ser exibida — qualquer um dos dois
 * sozinho e um meio-dado que a tela teria de fingir que entende.
 *
 * `null` nos dois apaga a equivalencia; ausentes nao mexem.
 */
function resolverEquivalencia(
  nome: unknown,
  quantidade: unknown
):
  | { ok: true; nome: string | null; quantidade: Prisma.Decimal | null }
  | { ok: false; erro: string } {
  const nomeVazio = nome === null || nome === undefined || String(nome).trim() === "";
  const qtdVazia =
    quantidade === null || quantidade === undefined || String(quantidade).trim() === "";

  if (nomeVazio && qtdVazia) return { ok: true, nome: null, quantidade: null };
  if (nomeVazio || qtdVazia) {
    return {
      ok: false,
      erro: "Informe o nome da porção E quanto ela vale, ou deixe os dois vazios.",
    };
  }

  const texto = String(quantidade).trim();
  if (!/^\d+(\.\d+)?$/.test(texto)) {
    return { ok: false, erro: "equivalenciaQuantidade deve ser um número positivo." };
  }
  const d = new Prisma.Decimal(texto);
  if (d.lessThanOrEqualTo(0)) {
    return { ok: false, erro: "equivalenciaQuantidade deve ser maior que zero." };
  }
  return { ok: true, nome: String(nome).trim().slice(0, 30), quantidade: d };
}

type VendaNoCardapio =
  | { modo: "criar"; categoryId: number; preco: string; descricao?: string }
  /** Vincula a um produto que JA existe no cardapio, via ficha de 1 unidade. */
  | { modo: "vincular"; productId: number };

/**
 * Dados do produto de cardapio que acompanha um insumo de REVENDA.
 *
 * POR QUE PRECO E CATEGORIA SAO OBRIGATORIOS
 *
 * `Product.ativo` e `Product.disponivel` nascem `true`, e o cardapio publico
 * filtra exatamente por esses dois. Um produto criado em silencio, sem preco,
 * apareceria para o cliente a R$ 0,00 no instante seguinte. Os dois campos
 * nao tem default possivel — ninguem alem do lojista sabe em que categoria a
 * Coca-Cola entra nem por quanto ela sai — entao sao pedidos, nao chutados.
 *
 * ZERO PASSA, VAZIO NAO. Brinde e cortesia sao precos reais. O que a
 * exigencia impede e o campo em branco virar R$ 0,00 sem ninguem decidir.
 */
function resolverVenda(
  valor: unknown,
  tipo: string | undefined
): { ok: true; venda: VendaNoCardapio | null } | { ok: false; erro: string } {
  if (valor === undefined || valor === null) return { ok: true, venda: null };

  if (tipo !== "REVENDA") {
    return {
      ok: false,
      erro: "Só insumo de Revenda vira produto do cardápio automaticamente.",
    };
  }

  const v = valor as Record<string, unknown>;

  /**
   * VINCULAR a um produto existente.
   *
   * O refrigerante ja estava no cardapio antes de alguem cadastrar o estoque
   * dele. Criar um segundo produto com o mesmo nome deixaria dois itens
   * iguais para o cliente escolher — o caminho certo e ligar o insumo novo ao
   * produto que ja esta la, com a mesma ficha de 1 unidade.
   */
  if (v.modo === "vincular") {
    const productId = Number(v.productId);
    if (!Number.isInteger(productId) || productId <= 0) {
      return { ok: false, erro: "Escolha o produto do cardápio a vincular." };
    }
    return { ok: true, venda: { modo: "vincular", productId } };
  }

  const categoryId = Number(v.categoryId);
  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    return { ok: false, erro: "Escolha a categoria do produto no cardápio." };
  }

  const preco = String(v.preco ?? "").trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(preco)) {
    return { ok: false, erro: "Informe o preço de venda." };
  }
  if (Number(preco) < 0) {
    return { ok: false, erro: "O preço de venda não pode ser negativo." };
  }

  const descricao = v.descricao === undefined || v.descricao === null
    ? undefined
    : String(v.descricao).trim() || undefined;

  return { ok: true, venda: { modo: "criar", categoryId, preco, descricao } };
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
        categoria: string | null;
        fornecedorPadraoId: number | null;
        fatorConversaoPadrao: Prisma.Decimal | null;
        equivalenciaNome: string | null;
        equivalenciaQuantidade: Prisma.Decimal | null;
        custoInformado: Prisma.Decimal | null;
        embalagemNome: string | null;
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
        i.categoria,
        i."fornecedorPadraoId",
        i."fatorConversaoPadrao",
        i."equivalenciaNome",
        i."equivalenciaQuantidade",
        i."custoInformado",
        i."embalagemNome",
        COALESCE(s.quantidade, 0) AS quantidade,
        CASE WHEN COALESCE(SUM(l.quantidade), 0) > 0
             THEN (SUM(l.quantidade * l."custoUnitario") / SUM(l.quantidade))::numeric(18,6)
             ELSE 0 END AS "custoMedio"
      FROM "Insumo" i
      LEFT JOIN "Stock" s ON s."insumoId" = i.id
      LEFT JOIN "StockLote" l ON l."insumoId" = i.id AND l.quantidade > 0 AND l."semOrigem" = false
      WHERE i."tenantId" = ${tenant.id}
      GROUP BY i.id, i.nome, i."unidadeBase", i.ativo, i."estoqueMinimo", i.tipo, i.codigo, i.categoria, i."fornecedorPadraoId", i."fatorConversaoPadrao", i."equivalenciaNome", i."equivalenciaQuantidade", i."custoInformado", i."embalagemNome", s.quantidade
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
        categoria: i.categoria,
        fornecedorPadraoId: i.fornecedorPadraoId,
        fatorConversaoPadrao:
          i.fatorConversaoPadrao === null ? null : i.fatorConversaoPadrao.toString(),
        equivalenciaNome: i.equivalenciaNome,
        equivalenciaQuantidade:
          i.equivalenciaQuantidade === null ? null : i.equivalenciaQuantidade.toString(),
        custoInformado:
          i.custoInformado === null ? null : i.custoInformado.toString(),
        embalagemNome: i.embalagemNome,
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
    const {
      nome,
      unidadeBase,
      estoqueMinimo,
      tipo,
      codigo,
      categoria,
      fornecedorPadraoId,
      fatorConversaoPadrao,
      equivalenciaNome,
      equivalenciaQuantidade,
      custoInformado,
      embalagemNome,
      duplicarDe,
      venda,
    } = req.body as {
      nome?: string;
      unidadeBase?: string;
      estoqueMinimo?: string;
      tipo?: string;
      codigo?: string | null;
      categoria?: string | null;
      fornecedorPadraoId?: unknown;
      fatorConversaoPadrao?: unknown;
      equivalenciaNome?: unknown;
      equivalenciaQuantidade?: unknown;
      custoInformado?: unknown;
      embalagemNome?: unknown;
      duplicarDe?: unknown;
      venda?: unknown;
    };

    if (!nome?.trim())
      return res.status(400).json({ error: "Nome é obrigatório." });
    if (!unidadeBase || !validarUnidade(unidadeBase)) {
      return res.status(400).json({
        error: `unidadeBase deve ser uma de: ${UNIDADES_VALIDAS.join(", ")}`,
      });
    }
    const categoriaLida = lerCategoria(categoria);
    if (!categoriaLida.ok) {
      return res.status(400).json({ error: categoriaLida.erro });
    }
    if (tipo !== undefined && !validarTipo(tipo)) {
      return res.status(400).json({
        error: `tipo deve ser um de: ${TIPOS_VALIDOS.join(", ")}`,
      });
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    /**
     * A grafia que a loja ja usa vence a recem-digitada — ver `reusarGrafia`.
     * A consulta so acontece quando ha categoria para gravar: nao se paga um
     * SELECT por insumo criado sem classificacao.
     */
    let categoriaFinal = categoriaLida.valor;
    if (categoriaFinal !== null) {
      const usadas = await prisma.insumo.findMany({
        where: { tenantId: tenant.id, categoria: { not: null } },
        select: { categoria: true },
        distinct: ["categoria"],
      });
      categoriaFinal = reusarGrafia(categoriaFinal, usadas.map((u) => u.categoria));
    }

    let padrao: number | null = null;
    let fatorPadrao: Prisma.Decimal | null = null;
    if (fatorConversaoPadrao !== undefined) {
      const f = resolverFatorPadrao(fatorConversaoPadrao);
      if (!f.ok) return res.status(400).json({ error: f.erro });
      fatorPadrao = f.valor;
    }

    let equivNome: string | null = null;
    let equivQtd: Prisma.Decimal | null = null;
    const mexeuNaEquivalencia =
      equivalenciaNome !== undefined || equivalenciaQuantidade !== undefined;
    if (mexeuNaEquivalencia) {
      const eq = resolverEquivalencia(equivalenciaNome, equivalenciaQuantidade);
      if (!eq.ok) return res.status(400).json({ error: eq.erro });
      equivNome = eq.nome;
      equivQtd = eq.quantidade;
    }

    if (fornecedorPadraoId !== undefined) {
      const r = await resolverFornecedorPadrao(fornecedorPadraoId, tenant.id);
      if (!r.ok) return res.status(400).json({ error: r.erro });
      padrao = r.id;
    }

    let custo: Prisma.Decimal | null = null;
    if (custoInformado !== undefined) {
      const c = resolverCustoInformado(custoInformado);
      if (!c.ok) return res.status(400).json({ error: c.erro });
      custo = c.valor;
    }

    /**
     * DUPLICAR UM INSUMO.
     *
     * O formulario ja carrega nome, medida, classificacao, minimo,
     * equivalencia e dados de compra — sao campos que a pessoa ve e ajusta.
     * O que ele NAO carrega e a RECEITA de um insumo fabricado: "Blend
     * Especial" sai de "Blend Normal" mudando uma carne, e remontar os itens
     * a mao e o trabalho que a copia existe para poupar.
     *
     * O id e validado contra o tenant: sem isso, mandar o id de outra loja
     * copiaria a receita dela, que e o que a casa tem de mais proprio.
     */
    let idOrigem: number | null = null;
    if (duplicarDe !== undefined && duplicarDe !== null && duplicarDe !== "") {
      idOrigem = parseInt(String(duplicarDe), 10);
      if (Number.isNaN(idOrigem)) {
        return res.status(400).json({ error: "duplicarDe inválido." });
      }
      const origem = await prisma.insumo.findFirst({
        where: { id: idOrigem, tenantId: tenant.id },
        select: { id: true },
      });
      if (!origem) {
        return res
          .status(404)
          .json({ error: "Insumo de origem não encontrado nesta loja." });
      }
    }

    const v = resolverVenda(venda, tipo);
    if (!v.ok) return res.status(400).json({ error: v.erro });
    if (v.venda?.modo === "criar") {
      const categoria = await prisma.category.findFirst({
        where: { id: v.venda.categoryId, id_tenant: tenant.id },
        select: { id: true },
      });
      if (!categoria) {
        return res
          .status(400)
          .json({ error: "Categoria inexistente ou de outra loja." });
      }
    }

    if (v.venda?.modo === "vincular") {
      const alvo = await prisma.product.findFirst({
        where: { id: v.venda.productId, id_tenant: tenant.id },
        select: { id: true, nome: true, fichaTecnica: { select: { id: true } } },
      });
      if (!alvo) {
        return res
          .status(400)
          .json({ error: "Produto inexistente ou de outra loja." });
      }
      /**
       * Produto que JA tem receita nao e vinculado em silencio: sobrescrever
       * apagaria a composicao que alguem montou. Quem quer trocar faz isso na
       * tela de Composicao, onde ve o que esta substituindo.
       */
      if (alvo.fichaTecnica) {
        return res.status(409).json({
          error: `"${alvo.nome}" já tem uma composição. Edite-a em Cardápio › Composição para apontar para este insumo.`,
        });
      }
    }

    try {
      /**
       * Insumo, produto e ficha nascem JUNTOS ou nenhum nasce.
       *
       * Sem a transacao, uma falha no meio deixaria um insumo de revenda sem
       * produto (invisivel no cardapio) ou — pior — um produto sem ficha, que
       * vende sem baixar estoque. Sao exatamente os dois estados quebrados
       * que esta automacao existe para acabar.
       */
      const { insumo, produto, vinculado } = await prisma.$transaction(async (tx) => {
        const insumo = await tx.insumo.create({
          data: {
            tenantId: tenant.id,
            nome: nome.trim(),
            unidadeBase,
            estoqueMinimo: new Prisma.Decimal(estoqueMinimo ?? 0),
            ...(tipo !== undefined ? { tipo } : {}),
            ...(codigo !== undefined ? { codigo: normalizarCodigo(codigo) } : {}),
            ...(categoria !== undefined ? { categoria: categoriaFinal } : {}),
            ...(fatorConversaoPadrao !== undefined
              ? { fatorConversaoPadrao: fatorPadrao }
              : {}),
            ...(fornecedorPadraoId !== undefined
              ? { fornecedorPadraoId: padrao }
              : {}),
            ...(mexeuNaEquivalencia
              ? { equivalenciaNome: equivNome, equivalenciaQuantidade: equivQtd }
              : {}),
            ...(custoInformado !== undefined ? { custoInformado: custo } : {}),
            ...(embalagemNome !== undefined
              ? { embalagemNome: nomeDaEmbalagem(embalagemNome) }
              : {}),
          },
        });

        /**
         * A receita da origem entra na MESMA transacao. Fora dela, uma falha
         * aqui deixaria um insumo "Fabricamos" sem receita — que a tela de
         * Fabricacao nao consegue produzir e a Lista de Compras trata como
         * folha, comprando um item que a casa faz.
         */
        if (idOrigem !== null) {
          const ficha = await tx.fichaTecnica.findFirst({
            where: { tenantId: tenant.id, insumoId: idOrigem },
            include: { itens: true },
          });
          if (ficha && ficha.itens.length > 0) {
            await tx.fichaTecnica.create({
              data: {
                tenantId: tenant.id,
                insumoId: insumo.id,
                rendimento: ficha.rendimento,
                itens: {
                  create: ficha.itens.map((i) => ({
                    insumoId: i.insumoId,
                    quantidade: i.quantidade,
                  })),
                },
              },
            });
          }
        }

        if (!v.venda) return { insumo, produto: null };

        /**
         * VINCULAR: o produto ja existe, so falta a ficha que liga a venda ao
         * estoque. Nada e criado no cardapio — o cliente continua vendo o
         * mesmo item, agora com baixa de estoque.
         */
        if (v.venda.modo === "vincular") {
          const alvo = await tx.product.findFirstOrThrow({
            where: { id: v.venda.productId, id_tenant: tenant.id },
            select: { id: true, nome: true, preco: true },
          });
          await tx.fichaTecnica.create({
            data: {
              tenantId: tenant.id,
              productId: alvo.id,
              itens: {
                create: [{ insumoId: insumo.id, quantidade: new Prisma.Decimal(1) }],
              },
            },
          });
          return { insumo, produto: alvo, vinculado: true };
        }

        const produto = await tx.product.create({
          data: {
            id_tenant: tenant.id,
            id_category: v.venda.categoryId,
            nome: nome.trim(),
            preco: Number(v.venda.preco),
            ...(v.venda.descricao ? { descricao: v.venda.descricao } : {}),
            /**
             * `ativo` SIM, `disponivel` NAO.
             *
             * Ativo e a intencao do lojista: ele acabou de dizer que vende
             * isto. Disponivel e a consequencia do estoque, e o estoque de um
             * insumo recem-criado e zero — o cardapio publico filtra pelos
             * dois, entao o produto fica fora ate a primeira entrada, que
             * chama recalcularDisponibilidade e o liga sozinho.
             */
            ativo: true,
            disponivel: false,
          },
        });

        // A ficha 1:1 e o que faz a venda baixar o estoque. Produto de
        // revenda sem ela venderia para sempre sem consumir nada.
        await tx.fichaTecnica.create({
          data: {
            tenantId: tenant.id,
            productId: produto.id,
            itens: { create: [{ insumoId: insumo.id, quantidade: new Prisma.Decimal(1) }] },
          },
        });

        return { insumo, produto, vinculado: false };
      });

      return res.status(201).json({
        ...insumo,
        estoqueMinimo: insumo.estoqueMinimo.toString(),
        produtoCriado: produto
          ? { id: produto.id, nome: produto.nome, preco: produto.preco, vinculado }
          : null,
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002"
      ) {
        const target = (e.meta?.target as string[] | undefined) ?? [];
        if (target.includes("codigo")) {
          return res
            .status(409)
            .json({ error: "Já existe um insumo com esse código." });
        }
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
    const {
      nome, estoqueMinimo, ativo, tipo, codigo, categoria, fornecedorPadraoId,
      fatorConversaoPadrao, equivalenciaNome, equivalenciaQuantidade, custoInformado,
      embalagemNome,
    } = req.body as {
        nome?: string;
        estoqueMinimo?: string;
        ativo?: boolean;
        tipo?: string;
        codigo?: string | null;
        categoria?: string | null;
        fornecedorPadraoId?: unknown;
        fatorConversaoPadrao?: unknown;
        equivalenciaNome?: unknown;
        equivalenciaQuantidade?: unknown;
        custoInformado?: unknown;
        embalagemNome?: unknown;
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
    const categoriaUpd = lerCategoria(categoria);
    if (!categoriaUpd.ok) {
      return res.status(400).json({ error: categoriaUpd.erro });
    }
    if (tipo !== undefined && !validarTipo(tipo)) {
      return res.status(400).json({
        error: `tipo deve ser um de: ${TIPOS_VALIDOS.join(", ")}`,
      });
    }

    const tenant = await tenantPorSlug(tenantSlug);
    if (!tenant)
      return res.status(404).json({ error: "Tenant não encontrado." });

    const insumo = await prisma.insumo.findFirst({
      where: { id: Number(id), tenantId: tenant.id },
    });
    if (!insumo)
      return res.status(404).json({ error: "Insumo não encontrado." });

    /**
     * A grafia que a loja ja usa vence a recem-digitada — ver `reusarGrafia`.
     * A consulta so acontece quando ha categoria para gravar: nao se paga um
     * SELECT por insumo criado sem classificacao.
     */
    let categoriaFinalUpd = categoriaUpd.valor;
    if (categoriaFinalUpd !== null) {
      const usadas = await prisma.insumo.findMany({
        where: { tenantId: tenant.id, categoria: { not: null } },
        select: { categoria: true },
        distinct: ["categoria"],
      });
      categoriaFinalUpd = reusarGrafia(categoriaFinalUpd, usadas.map((u) => u.categoria));
    }

    let padrao: number | null = null;
    let fatorPadraoUpd: Prisma.Decimal | null = null;
    if ("fatorConversaoPadrao" in req.body) {
      const f = resolverFatorPadrao(fatorConversaoPadrao);
      if (!f.ok) return res.status(400).json({ error: f.erro });
      fatorPadraoUpd = f.valor;
    }

    /**
     * A equivalencia e um PAR: os dois campos sao lidos juntos mesmo que o
     * body mande so um. Validar isoladamente deixaria passar um update que
     * apaga o nome e mantem a quantidade, e o banco recusaria com um erro de
     * constraint que nao diz nada a quem usa a tela.
     */
    let equivNomeUpd: string | null = null;
    let equivQtdUpd: Prisma.Decimal | null = null;
    const mexeuNaEquivalencia =
      "equivalenciaNome" in req.body || "equivalenciaQuantidade" in req.body;
    if (mexeuNaEquivalencia) {
      const eq = resolverEquivalencia(
        "equivalenciaNome" in req.body ? equivalenciaNome : insumo.equivalenciaNome,
        "equivalenciaQuantidade" in req.body
          ? equivalenciaQuantidade
          : insumo.equivalenciaQuantidade
      );
      if (!eq.ok) return res.status(400).json({ error: eq.erro });
      equivNomeUpd = eq.nome;
      equivQtdUpd = eq.quantidade;
    }

    let custoUpd: Prisma.Decimal | null = null;
    if ("custoInformado" in req.body) {
      const c = resolverCustoInformado(custoInformado);
      if (!c.ok) return res.status(400).json({ error: c.erro });
      custoUpd = c.valor;
    }

    if ("fornecedorPadraoId" in req.body) {
      const r = await resolverFornecedorPadrao(fornecedorPadraoId, tenant.id);
      if (!r.ok) return res.status(400).json({ error: r.erro });
      padrao = r.id;
    }

    try {
      // "codigo" ausente do body => não mexe. "codigo" presente (mesmo
      // "" ou null) => normaliza e grava, permitindo limpar o campo.
      const atualizado = await prisma.insumo.update({
        where: { id: insumo.id },
        data: {
          ...(nome !== undefined ? { nome: nome.trim() } : {}),
          ...(estoqueMinimo !== undefined
            ? { estoqueMinimo: new Prisma.Decimal(estoqueMinimo) }
            : {}),
          ...(ativo !== undefined ? { ativo } : {}),
          ...(tipo !== undefined ? { tipo } : {}),
          ...("codigo" in req.body
            ? { codigo: normalizarCodigo(codigo ?? null) }
            : {}),
          // Ausente => nao mexe. Presente (inclusive null) => grava,
          // permitindo limpar a preferencia. Mesma regra do codigo.
          ...("fatorConversaoPadrao" in req.body
            ? { fatorConversaoPadrao: fatorPadraoUpd }
            : {}),
          ...("fornecedorPadraoId" in req.body
            ? { fornecedorPadraoId: padrao }
            : {}),
          ...(mexeuNaEquivalencia
            ? {
                equivalenciaNome: equivNomeUpd,
                equivalenciaQuantidade: equivQtdUpd,
              }
            : {}),
          // Ausente => nao mexe. Presente (inclusive null) => grava,
          // permitindo limpar o preco informado.
          ...("custoInformado" in req.body ? { custoInformado: custoUpd } : {}),
          ...("embalagemNome" in req.body
            ? { embalagemNome: nomeDaEmbalagem(embalagemNome) }
            : {}),
          // Mesma regra do codigo: ausente nao mexe, presente grava —
          // inclusive null, que e como se volta a "sem categoria".
          ...("categoria" in req.body ? { categoria: categoriaFinalUpd } : {}),
        },
      });
      return res.json({
        ...atualizado,
        estoqueMinimo: atualizado.estoqueMinimo.toString(),
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002"
      ) {
        const target = (e.meta?.target as string[] | undefined) ?? [];
        if (target.includes("codigo")) {
          return res
            .status(409)
            .json({ error: "Já existe um insumo com esse código." });
        }
        return res
          .status(409)
          .json({ error: "Já existe um insumo com esse nome." });
      }
      console.error("Erro ao atualizar insumo:", e);
      return res.status(500).json({ error: "Erro ao atualizar insumo." });
    }
  } catch (e) {
    console.error("Erro ao atualizar insumo:", e);
    return res.status(500).json({ error: "Erro ao atualizar insumo." });
  }
};

/**
 * Exclui um insumo.
 *
 * O QUE IMPEDE A EXCLUSAO, E POR QUE
 *
 * 1. MOVIMENTO NO RAZAO. O razao e append-only — ha ate um trigger no banco
 *    (`stock_movement_append_only`) que recusa DELETE. Apagar o insumo
 *    deixaria movimentos apontando para um registro que nao existe mais, ou
 *    exigiria apagar o historico, que e exatamente o que o trigger impede.
 *    Para este caso existe o `ativo: false`: some das listas de lancamento e
 *    o passado continua auditavel.
 *
 * 2. USADO NA RECEITA DE OUTRO. Apagar silenciosamente mudaria a composicao
 *    de produtos que ninguem tocou — a venda passaria a consumir menos do
 *    que consome de verdade, e o furo so apareceria na reconciliacao.
 *
 * A receita PROPRIA do insumo (`fichaPropria`) nao impede: ela pertence a ele
 * e vai junto. Lote e saldo tambem: sem movimento, nao ha historico a
 * preservar neles.
 */
export const excluirInsumo = async (req: Request, res: Response) => {
  try {
    const { tenantSlug, id } = req.params;
    const insumoId = Number(id);
    if (!Number.isInteger(insumoId)) {
      return res.status(400).json({ error: "id inválido." });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true },
    });
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const insumo = await prisma.insumo.findFirst({
      where: { id: insumoId, tenantId: tenant.id },
      select: {
        id: true,
        nome: true,
        _count: { select: { movimentos: true, usadoEmFichas: true } },
      },
    });
    if (!insumo) {
      return res.status(404).json({ error: "Insumo não encontrado." });
    }

    if (insumo._count.movimentos > 0) {
      return res.status(409).json({
        error:
          `"${insumo.nome}" já tem ${insumo._count.movimentos} movimento(s) no estoque e ` +
          `não pode ser excluído — o razão é imutável por design. ` +
          `Desative-o: ele sai das listas e o histórico continua auditável.`,
        motivo: "TEM_MOVIMENTO",
      });
    }

    if (insumo._count.usadoEmFichas > 0) {
      // Nomeia ONDE ele e usado: "esta em uso" sem dizer onde obriga a abrir
      // as receitas uma a uma para descobrir.
      const usos = await prisma.fichaTecnicaItem.findMany({
        where: { insumoId },
        select: {
          ficha: {
            select: {
              product: { select: { nome: true } },
              insumo: { select: { nome: true } },
            },
          },
        },
        take: 10,
      });
      const nomes = usos
        .map((u) => u.ficha.product?.nome ?? u.ficha.insumo?.nome)
        .filter(Boolean);

      return res.status(409).json({
        error:
          `"${insumo.nome}" é usado na composição de ${nomes.join(", ")}. ` +
          `Remova-o dessas receitas antes de excluir.`,
        motivo: "USADO_EM_FICHA",
        usadoEm: nomes,
      });
    }

    // Saldo, lotes e a receita propria vao junto: sem movimento, nao ha
    // historico que eles preservem.
    await prisma.$transaction([
      prisma.fichaTecnicaItem.deleteMany({ where: { ficha: { insumoId } } }),
      prisma.fichaTecnica.deleteMany({ where: { insumoId } }),
      prisma.stockLote.deleteMany({ where: { insumoId } }),
      prisma.stock.deleteMany({ where: { insumoId } }),
      prisma.insumo.delete({ where: { id: insumoId } }),
    ]);

    console.log(`[estoque] insumo ${insumoId} (${insumo.nome}) excluído`);
    return res.status(204).send();
  } catch (e) {
    console.error("[estoque] falha ao excluir insumo:", e);
    return res.status(500).json({
      error: "Falha ao excluir o insumo.",
      detalhe: (e as Error).message,
    });
  }
};
