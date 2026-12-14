import { Request, Response } from "express";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/**
 * Texto aparado, ou `null` quando nao ha nada util.
 *
 * O titulo do grupo e opcional: `null` quer dizer "nao personalizado, use o
 * nome". Uma string vazia atravessaria o fallback e poria um cabecalho em
 * branco no cardapio do cliente.
 */
/**
 * Limite de repeticao da MESMA opcao.
 *
 * `null` e 1 significam a mesma coisa para quem le — "sem repeticao" — mas
 * guardar `null` deixa o dado honesto: 1 afirmaria uma regra que ninguem
 * escolheu, e e o valor que o grupo teria se o campo fosse obrigatorio.
 * Valor invalido tambem cai em null, porque um limite que nao se entende nao
 * pode virar um limite inventado.
 */
function repeticao(valor: unknown): number | null {
  if (valor === null || valor === undefined || String(valor).trim() === "") {
    return null;
  }
  const n = parseInt(String(valor), 10);
  if (!Number.isInteger(n) || n <= 1) return null;
  return n;
}

function textoOuNulo(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  const texto = String(valor).trim().slice(0, 80);
  return texto === "" ? null : texto;
}

/**
 * `max_escolha` que a ESCRITA aceita: inteiro maior que zero (numero ou texto
 * numerico). Devolve `undefined` para o que nao e.
 *
 * So guarda a entrada de dado NOVO. A leitura (`validarEscolhas`) continua
 * tratando dado velho e ruim (<= 0, nao inteiro) como "sem teto": nao
 * unificar, uma recusa na leitura derrubaria pedido legitimo.
 */
function maximoValido(valor: unknown): number | undefined {
  const n =
    typeof valor === "number"
      ? valor
      : typeof valor === "string" && /^\s*\d+\s*$/.test(valor)
        ? Number(valor)
        : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

const ERRO_MAXIMO =
  "max_escolha deve ser um número inteiro maior que zero (o máximo de unidades do grupo).";

// Criar um novo grupo de complementos
export const createComplementsGroup = async (req: Request, res: Response) => {
  const {
    nome, titulo, min_escolha, max_escolha, max_por_opcao, destaque, ativo = true,
  } = req.body;
  const tenantSlug = req.params.tenantSlug;

  if (!nome) {
    return res.status(400).json({ error: "Nome é obrigatório" });
  }

  if (!tenantSlug) {
    return res.status(400).json({ error: "Slug do tenant é obrigatório" });
  }

  // Ausente (undefined, null ou "") mantem o padrao 1; presente tem de valer.
  const maximoAusente =
    max_escolha === undefined || max_escolha === null || max_escolha === "";
  const maximo = maximoAusente ? 1 : maximoValido(max_escolha);
  if (maximo === undefined) {
    return res.status(400).json({ error: ERRO_MAXIMO });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    // Grupo novo entra no FIM da ordem do lojista: maior `ordem` da loja + 1
    // (1 se nao ha grupos; o reordenar grava 1..n). Sem isso o default 0 faria
    // o grupo novo pular para o topo, acima de tudo que o lojista posicionou.
    //
    // Corrida CONHECIDA E ACEITA: dois grupos criados no mesmo instante podem
    // calcular a mesma `ordem`. Tudo bem: o empate cai no desempate por `id`
    // que toda listagem ja aplica, os dois ficam no fim em ordem de criacao e
    // o proximo arrastar resolve. NAO "conserte" com transacao/lock: nao compra
    // nada (a leitura do max nao trava insercoes concorrentes sem isolamento
    // serializavel) e so adiciona custo e retentativas.
    const { _max } = await prisma.complements.aggregate({
      where: { id_tenant: tenant.id },
      _max: { ordem: true },
    });
    const proximaOrdem = (_max.ordem ?? 0) + 1;

    const newComplementsGroup = await prisma.complements.create({
      data: {
        nome,
        ordem: proximaOrdem,
        // Vazio vira `null`: null significa "use o nome", e string vazia
        // deixaria o cliente lendo um titulo em branco.
        titulo: textoOuNulo(titulo),
        min_escolha: min_escolha ? parseInt(min_escolha) : 0,
        max_escolha: maximo,
        max_por_opcao: repeticao(max_por_opcao),
        // Formulario manda booleano como string; so "true" liga.
        destaque: destaque === true || destaque === "true",
        ativo,
        tenant: {
          connect: {
            id: tenant.id,
          },
        },
      },
    });

    res.status(201).json(newComplementsGroup);
  } catch (error) {
    console.error("Erro ao criar grupo de complementos:", error);
    res
      .status(500)
      .json({ error: "Erro ao criar grupo de complementos", details: error });
  }
};

// Obter todos os grupos de complementos
export const getAllComplementsGroups = async (req: Request, res: Response) => {
  const tenantSlug = req.params.tenantSlug;

  if (!tenantSlug) {
    return res.status(400).json({ error: "Slug do tenant é obrigatório." });
  }

  try {
    // Buscar o tenant pelo slug
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant não encontrado." });
    }

    const groups = await prisma.complements.findMany({
      where: {
        id_tenant: tenant.id,
      },
      // `id` como desempate: sem segundo criterio, grupos de mesma ordem
      // voltariam a depender do plano do Postgres.
      orderBy: [{ ordem: "asc" }, { id: "asc" }],
      include: {
        items: {
          include: {
            product: true,
          },
        },
      },
    });

    res.status(200).json(groups);
  } catch (error) {
    console.error("Erro ao obter grupos de complementos:", error);
    res
      .status(500)
      .json({ error: "Erro ao obter grupos de complementos", details: error });
  }
};

/**
 * O grupo DESTA loja, ou `null`.
 *
 * O id do grupo e global e chega pela URL, assim como o slug: cruzar os dois
 * e o que impede uma loja de alcancar o grupo de outra. O middleware
 * `exigirMembroDoTenant` barra o pedido antes de chegar aqui, mas a trava
 * mora tambem na consulta — uma rota remontada um dia sem o middleware
 * continuaria recusando o id alheio em vez de reescrever a loja do vizinho.
 */
async function grupoDaLoja(
  tenantSlug: string | undefined,
  groupId: number
): Promise<{ id: number; id_tenant: number; ativo: boolean } | null> {
  if (!tenantSlug || !Number.isInteger(groupId)) return null;

  const tenant = await prisma.tenant.findUnique({
    where: { slug: tenantSlug },
    select: { id: true },
  });
  if (!tenant) return null;

  return prisma.complements.findFirst({
    where: { id: groupId, id_tenant: tenant.id },
    select: { id: true, id_tenant: true, ativo: true },
  });
}

// Obter um grupo de complementos específico
export const getComplementsGroupById = async (req: Request, res: Response) => {
  const { groupId, tenantSlug } = req.params;

  try {
    const doTenant = await grupoDaLoja(tenantSlug, parseInt(groupId));
    if (!doTenant) {
      return res
        .status(404)
        .json({ error: "Grupo de complementos não encontrado" });
    }

    const group = await prisma.complements.findUnique({
      where: { id: doTenant.id },
      include: {
        items: true,
        tenant: true,
      },
    });

    if (!group) {
      return res
        .status(404)
        .json({ error: "Grupo de complementos não encontrado" });
    }

    res.status(200).json(group);
  } catch (error) {
    console.error("Erro ao obter grupo de complementos:", error);
    res
      .status(500)
      .json({ error: "Erro ao obter grupo de complementos", details: error });
  }
};

// Atualizar um grupo de complementos
export const updateComplementsGroup = async (req: Request, res: Response) => {
  const { groupId, tenantSlug } = req.params;
  const { nome, titulo, min_escolha, max_escolha, max_por_opcao, destaque, ativo } = req.body;

  // Ausente nao mexe; presente (inclusive null e "") tem de ser inteiro > 0.
  if (max_escolha !== undefined && maximoValido(max_escolha) === undefined) {
    return res.status(400).json({ error: ERRO_MAXIMO });
  }

  const dataToUpdate: any = {};
  if (nome) dataToUpdate.nome = nome;
  // Presente (inclusive "") grava; ausente nao mexe. E assim que se LIMPA o
  // titulo e volta a valer o nome.
  if ("titulo" in req.body) dataToUpdate.titulo = textoOuNulo(titulo);
  if (min_escolha !== undefined)
    dataToUpdate.min_escolha = parseInt(min_escolha);
  if ("max_por_opcao" in req.body)
    dataToUpdate.max_por_opcao = repeticao(max_por_opcao);
  // Ausente nao mexe: salvar so o nome nao tira o grupo da vitrine.
  if ("destaque" in req.body)
    dataToUpdate.destaque = destaque === true || destaque === "true";
  if (max_escolha !== undefined)
    dataToUpdate.max_escolha = maximoValido(max_escolha);
  if (ativo !== undefined) dataToUpdate.ativo = ativo;

  try {
    const doTenant = await grupoDaLoja(tenantSlug, parseInt(groupId));
    if (!doTenant) {
      return res
        .status(404)
        .json({ error: "Grupo de complementos não encontrado" });
    }

    const updatedGroup = await prisma.complements.update({
      // `id_tenant` no `where`, e nao so o id: a trava da escrita nao pode
      // depender de a checagem acima ter sido feita.
      where: { id: doTenant.id, id_tenant: doTenant.id_tenant },
      data: dataToUpdate,
      include: {
        items: true,
        tenant: true,
      },
    });
    res.status(200).json(updatedGroup);
  } catch (error) {
    console.error("Erro ao atualizar grupo de complementos:", error);
    res.status(500).json({
      error: "Erro ao atualizar grupo de complementos",
      details: error,
    });
  }
};

// Deletar um grupo de complementos
export const deleteComplementsGroup = async (req: Request, res: Response) => {
  const { groupId, tenantSlug } = req.params;

  try {
    const doTenant = await grupoDaLoja(tenantSlug, parseInt(groupId));
    if (!doTenant) {
      return res
        .status(404)
        .json({ error: "Grupo de complementos não encontrado" });
    }

    // Primeiro, deletar todos os itens associados ao grupo
    await prisma.complement.deleteMany({
      where: {
        complementsId: doTenant.id,
        complements: { id_tenant: doTenant.id_tenant },
      },
    });

    // Depois, deletar o grupo. O `id_tenant` repete a checagem acima dentro
    // da propria escrita: apagar o grupo de outra loja seria irreversivel.
    await prisma.complements.delete({
      where: { id: doTenant.id, id_tenant: doTenant.id_tenant },
    });

    res.status(204).send();
  } catch (error) {
    console.error("Erro ao deletar grupo de complementos:", error);
    res
      .status(500)
      .json({ error: "Erro ao deletar grupo de complementos", details: error });
  }
};

/**
 * Liga e desliga um grupo de complementos.
 *
 * O campo `ativo` existia na tabela desde o inicio e o painel ja mostrava um
 * interruptor para ele, mas nenhuma rota o escrevia e nenhuma consulta o lia:
 * o cardapio do cliente devolvia o grupo desligado do mesmo jeito. Esta rota
 * fecha a metade da escrita; o `where` em getProductsByTenantActive fecha a
 * da leitura. Sem as duas, desligar um grupo nao tira nada do cardapio.
 */
export const toggleComplementsGroupStatus = async (
  req: Request,
  res: Response
) => {
  const groupId = parseInt(req.params.groupId, 10);
  const { tenantSlug } = req.params;

  if (isNaN(groupId)) {
    return res.status(400).json({ error: "ID do grupo invalido." });
  }

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });

    if (!tenant) {
      return res.status(404).json({ error: "Tenant nao encontrado." });
    }

    // O filtro por id_tenant e o que impede uma loja de alternar o grupo de
    // outra: so o id do grupo vem da URL, e ele e global.
    const grupo = await prisma.complements.findFirst({
      where: { id: groupId, id_tenant: tenant.id },
    });

    if (!grupo) {
      return res.status(404).json({
        error: "Grupo de complementos nao encontrado ou nao pertence ao tenant.",
      });
    }

    const atualizado = await prisma.complements.update({
      // O `id_tenant` repete no `where` o filtro do `findFirst` acima: a
      // escrita nao fica dependendo de a leitura anterior ter sido feita.
      where: { id: groupId, id_tenant: tenant.id },
      data: { ativo: !grupo.ativo },
    });

    return res.status(200).json(atualizado);
  } catch (error) {
    console.error("Erro ao alternar status do grupo de complementos:", error);
    return res.status(500).json({
      error: "Erro ao alternar status do grupo de complementos",
      details: error,
    });
  }
};

/**
 * Em QUAIS PRODUTOS este grupo e oferecido.
 *
 * O vinculo entre grupo e produto sempre existiu, mas so era editavel pelo
 * lado do produto: para por "Escolha seu molho" em doze lanches era preciso
 * abrir doze produtos, um a um, e marcar o grupo em cada. Esta rota inverte
 * a pergunta — "quem oferece este grupo?" — e resolve os doze de uma vez.
 *
 * SUBSTITUI A LISTA INTEIRA (`set`), nao acrescenta.
 *
 * E o que casa com a tela: um dialogo de caixas marcadas mostra o estado
 * completo, e salvar significa "e isto". Um endpoint incremental obrigaria a
 * tela a calcular adicoes e remocoes e a mandar duas chamadas, com a chance
 * de uma passar e a outra nao — e ai a tela mostraria algo que o banco nao
 * tem. Lista vazia e uma escolha valida: desvincula o grupo de todos.
 */
export const definirProdutosDoGrupo = async (req: Request, res: Response) => {
  const groupId = Number(req.params.groupId);
  if (!Number.isInteger(groupId) || groupId <= 0) {
    return res.status(400).json({ error: "Grupo inválido." });
  }

  const bruto = req.body?.productIds;
  if (!Array.isArray(bruto)) {
    return res.status(400).json({ error: "Informe productIds como lista." });
  }

  /**
   * Estrito, e nao tolerante: um id invalido no meio da lista RECUSA a
   * chamada inteira em vez de ser descartado. Descartar em silencio faria a
   * tela mostrar doze vinculados e o banco guardar onze — e o unico sinal
   * seria o lojista reparar, semanas depois, que um lanche nao oferece o
   * molho.
   */
  const invalidos = bruto.filter(
    (id: unknown) => !Number.isInteger(Number(id)) || Number(id) <= 0
  );
  if (invalidos.length > 0) {
    return res.status(400).json({ error: "Há identificador de produto inválido na lista." });
  }

  const productIds = [...new Set(bruto.map((id: unknown) => Number(id)))];

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: req.params.tenantSlug },
      select: { id: true },
    });
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const grupo = await prisma.complements.findFirst({
      where: { id: groupId, id_tenant: tenant.id },
      select: { id: true, nome: true },
    });
    if (!grupo) return res.status(404).json({ error: "Grupo não encontrado." });

    const produtos = await prisma.product.findMany({
      where: { id: { in: productIds }, id_tenant: tenant.id },
      select: { id: true, nome: true, isComplement: true },
    });

    // Id que nao e desta loja (ou nao existe) nao pode passar em silencio: a
    // tela mostraria doze vinculados e o banco teria onze.
    if (produtos.length !== productIds.length) {
      return res.status(404).json({
        error: "Um ou mais produtos não pertencem a esta loja.",
        detalhe: {
          encontrados: produtos.length,
          enviados: productIds.length,
        },
      });
    }

    /**
     * Produto que E uma opcao nao pode OFERECER grupos.
     *
     * A mesma regra ja existe no lado do produto (productController recusa
     * `isComplement` com grupos). Sem repeti-la aqui, a tela de grupos seria
     * um caminho lateral para criar exatamente o estado que o outro lado
     * proibe — e um complemento que abre outro grupo nao tem tela no
     * cardapio para ser escolhido.
     */
    const opcoes = produtos.filter((p) => p.isComplement);
    if (opcoes.length > 0) {
      return res.status(400).json({
        error: `${opcoes.map((p) => `"${p.nome}"`).join(", ")} ${
          opcoes.length === 1 ? "é uma opção e não pode" : "são opções e não podem"
        } oferecer grupos de complementos.`,
      });
    }

    await prisma.complements.update({
      // O `id_tenant` repete no `where` o filtro do `findFirst` acima.
      where: { id: grupo.id, id_tenant: tenant.id },
      data: { products: { set: productIds.map((id) => ({ id })) } },
    });

    return res.status(200).json({
      groupId: grupo.id,
      productIds,
      total: productIds.length,
    });
  } catch (e) {
    console.error("[complementos] falha ao definir produtos do grupo:", e);
    return res.status(500).json({
      error: "Falha ao salvar os produtos deste grupo.",
      detalhe: (e as Error).message,
    });
  }
};

/**
 * Reordena os grupos de complementos do tenant.
 *
 * Recebe a lista de ids NA ORDEM desejada e grava a posicao de cada um. A
 * lista inteira, e nao "mova o grupo X para a posicao 3": com duas pessoas
 * mexendo, posicoes relativas se embaralham, enquanto uma lista completa
 * descreve o resultado sem ambiguidade.
 *
 * A ordem importa para o cliente: "ponto da carne" vem antes de "bacon
 * extra" porque a ordem e a conversa.
 *
 * Tudo numa transacao: metade das posicoes gravadas deixaria a pagina do
 * produto numa ordem que ninguem escolheu.
 */
export const reordenarGrupos = async (req: Request, res: Response) => {
  const { tenantSlug } = req.params;
  const { ids } = req.body as { ids?: unknown };

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: "Envie a lista de ids na ordem desejada." });
  }

  const numeros = ids.map((i) => Number(i));
  if (numeros.some((n) => !Number.isInteger(n))) {
    return res.status(400).json({ error: "A lista deve conter apenas ids." });
  }
  if (new Set(numeros).size !== numeros.length) {
    return res.status(400).json({ error: "A lista tem ids repetidos." });
  }

  try {
    const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug } });
    if (!tenant) return res.status(404).json({ error: "Tenant not found" });

    const doTenant = await prisma.complements.findMany({
      where: { id_tenant: tenant.id },
      select: { id: true },
    });
    const conhecidos = new Set(doTenant.map((g) => g.id));

    /**
     * A lista precisa cobrir TODOS os grupos da loja. Recebendo um
     * subconjunto, os de fora ficariam com a ordem antiga e poderiam colidir
     * com as novas posicoes — a pagina do produto sairia numa ordem que
     * ninguem pediu.
     */
    if (numeros.some((n) => !conhecidos.has(n))) {
      return res
        .status(400)
        .json({ error: "A lista tem grupo inexistente ou de outra loja." });
    }
    if (numeros.length !== doTenant.length) {
      return res.status(409).json({
        error:
          "A lista nao cobre todos os grupos da loja. Recarregue a tela: algum foi criado ou removido enquanto voce reordenava.",
      });
    }

    await prisma.$transaction(
      numeros.map((id, indice) =>
        prisma.complements.update({
          // `id_tenant` tambem na escrita, e nao so na conferencia acima.
          where: { id, id_tenant: tenant.id },
          data: { ordem: indice + 1 },
        })
      )
    );

    const grupos = await prisma.complements.findMany({
      where: { id_tenant: tenant.id },
      orderBy: [{ ordem: "asc" }, { id: "asc" }],
    });
    return res.json(grupos);
  } catch (error) {
    console.error("Erro ao reordenar grupos:", error);
    return res.status(500).json({ error: "Erro ao reordenar grupos." });
  }
};
