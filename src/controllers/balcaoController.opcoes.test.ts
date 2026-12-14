import { describe, it, expect, beforeEach, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { registrarVenda, listarVendas } from "./balcaoController";

/**
 * A VENDA DE BALCAO TAMBEM GRAVA NAS DUAS TABELAS.
 *
 * Ate aqui o balcao gravava so a junção legada (`_ComplementToOrder_Product`),
 * que tem unico em (A,B) e por isso NAO TEM ONDE guardar "2x". Toda venda de
 * balcao nascia sem uma linha sequer em `Order_Product_Complement` — e a
 * comanda, quando migrar (Task 11), sairia SEM AS OPCOES justamente no
 * caminho que a loja real usa o dia inteiro.
 *
 * O payload do balcao diz "2x" REPETINDO o id. Ele converge para
 * `{ id, quantidade }` em `agruparEscolhas`, igual ao do delivery: a tabela
 * nova guarda a quantidade e o preco congelado, e a legada continua como
 * sombra — um par por opcao distinta — para os leitores ainda nao migrados.
 */

/**
 * Interruptor para o teste de atomicidade.
 *
 * `aplicarMovimentos` roda DENTRO da transacao da venda, depois das duas
 * escritas de opcao, e recebe o proprio `tx` como primeiro argumento. Isso o
 * torna o unico ponto de onde da para OLHAR o estado nao-commitado: o mock
 * conta as duas tabelas por `tx`, guarda os numeros, e so entao estoura.
 *
 * Sem essa leitura o teste nao distingue "escreveu dentro da transacao" de
 * "escreveu depois dela" — nos dois casos as tabelas acabam vazias quando a
 * transacao explode. As DUAS contagens importam: contar so a tabela nova
 * deixaria passar quem trocasse o `connect` legado por um `update`
 * pos-commit.
 */
let falharNoEstoque = false;
let vezesNoEstoque = 0;
let opcoesVistasDentroDaTransacao: number | null = null;
let legadasVistasDentroDaTransacao: number | null = null;
vi.mock("../services/estoque/aplicarMovimentos", async (importOriginal) => {
  const real = await importOriginal<
    typeof import("../services/estoque/aplicarMovimentos")
  >();
  return {
    ...real,
    aplicarMovimentos: async (...args: any[]) => {
      vezesNoEstoque++;
      if (falharNoEstoque) {
        const tx = args[0];
        const orderId = args[2]?.orderId;
        const novas = await tx.$queryRawUnsafe(
          `SELECT COUNT(*)::int AS n
             FROM "Order_Product_Complement" opc
             JOIN "Order_Product" op ON op."id" = opc."id_order_product"
            WHERE op."id_order" = $1`,
          orderId
        );
        opcoesVistasDentroDaTransacao = novas[0].n;
        const legadas = await tx.$queryRawUnsafe(
          `SELECT COUNT(*)::int AS n
             FROM "_ComplementToOrder_Product" j
             JOIN "Order_Product" op ON op."id" = j."B"
            WHERE op."id_order" = $1`,
          orderId
        );
        legadasVistasDentroDaTransacao = legadas[0].n;
        throw new Error("falha proposital depois do insert");
      }
      return (real.aplicarMovimentos as any)(...args);
    },
  };
});

function mockRes() {
  const res: any = {};
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  res.send = () => res;
  return res;
}

const SLUG = "test-balcao-opcoes";

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  await prismaTest.order_Product.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.order_Status.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.order_User.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.impressoraDaLoja.deleteMany({ where: { tenantId: tenant.id } });
  await prismaTest.order.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.complement.deleteMany({
    where: { complements: { id_tenant: tenant.id } },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.formasPagamento.deleteMany({ where: { tenantId: tenant.id } });

  const categoria = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Lanches" },
  });
  const pix = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX", ativo: true },
  });

  const pao = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Pão", unidadeBase: "g" },
  });
  const creme = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Creme", unidadeBase: "g" },
  });
  const lote = (insumoId: number, qtd: string) =>
    prismaTest.stockLote.create({
      data: {
        tenantId: tenant.id,
        insumoId,
        quantidade: new Prisma.Decimal(qtd),
        custoUnitario: new Prisma.Decimal("0.05"),
        semOrigem: false,
      },
    });
  await lote(pao.id, "10000");
  await lote(creme.id, "10000");
  await prismaTest.stock.createMany({
    data: [
      { tenantId: tenant.id, insumoId: pao.id, quantidade: new Prisma.Decimal(10000) },
      { tenantId: tenant.id, insumoId: creme.id, quantidade: new Prisma.Decimal(10000) },
    ],
  });

  const lanche = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: categoria.id, nome: "X-Tudo", preco: 20 },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id,
      productId: lanche.id,
      itens: { create: [{ insumoId: pao.id, quantidade: new Prisma.Decimal(100) }] },
    },
  });

  const cremosinho = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Cremosinho",
      preco: 2.5,
      isComplement: true,
    },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id,
      productId: cremosinho.id,
      itens: { create: [{ insumoId: creme.id, quantidade: new Prisma.Decimal(10) }] },
    },
  });
  const cheddar = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Cheddar",
      preco: 4,
      isComplement: true,
    },
  });

  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "Molhos",
      titulo: "Escolha os molhos",
      min_escolha: 0,
      max_escolha: 4,
      max_por_opcao: 2,
      products: { connect: { id: lanche.id } },
    },
  });
  const opcao = await prismaTest.complement.create({
    // `null` = herda os R$ 2,50 do produto.
    data: { complementsId: grupo.id, productId: cremosinho.id, precoNoGrupo: null },
  });
  const opcaoGratis = await prismaTest.complement.create({
    // ZERO DELIBERADO: "aqui nao se cobra", e nao "nao definido".
    data: { complementsId: grupo.id, productId: cheddar.id, precoNoGrupo: 0 },
  });
  // Uma TERCEIRA opcao, para a venda de duas linhas poder dar a cada linha
  // opcoes diferentes das da outra — e ai ver qual linha ficou com o que.
  const barbecue = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Barbecue",
      preco: 9,
      isComplement: true,
    },
  });
  const opcaoBarbecue = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: barbecue.id, precoNoGrupo: 1.5 },
  });

  return { tenant, pix, lanche, opcao, opcaoGratis, opcaoBarbecue, pao, creme };
}

async function vender(slug: string, body: any) {
  const res = mockRes();
  await registrarVenda({ params: { tenantSlug: slug }, body } as any, res);
  return res;
}

/** As linhas da tabela NOVA de uma venda. */
function opcoesNovas(orderId: number) {
  return prismaTest.$queryRawUnsafe<
    { id_complement: number; quantidade: number; preco_unitario: number }[]
  >(
    `SELECT opc."id_complement", opc."quantidade", opc."preco_unitario"
       FROM "Order_Product_Complement" opc
       JOIN "Order_Product" op ON op."id" = opc."id_order_product"
      WHERE op."id_order" = $1
      ORDER BY opc."id_complement"`,
    orderId
  );
}

/** Os pares da junção LEGADA. "A" = Complement, "B" = Order_Product. */
function paresLegados(orderId: number) {
  return prismaTest.$queryRawUnsafe<{ A: number; B: number }[]>(
    `SELECT j."A", j."B"
       FROM "_ComplementToOrder_Product" j
       JOIN "Order_Product" op ON op."id" = j."B"
      WHERE op."id_order" = $1
      ORDER BY j."A"`,
    orderId
  );
}

/**
 * Cada opcao da venda COM O ID DA LINHA a que ela pertence.
 *
 * Contar opcoes do pedido inteiro nao basta: numa venda de duas linhas, uma
 * escrita que pendurasse tudo na primeira linha daria a MESMA contagem total.
 * O que distingue e de quem e cada opcao.
 */
function opcoesPorLinha(orderId: number) {
  return prismaTest.$queryRawUnsafe<
    {
      id_order_product: number;
      id_complement: number;
      quantidade: number;
      preco_unitario: number;
    }[]
  >(
    `SELECT op."id" AS id_order_product, opc."id_complement",
            opc."quantidade", opc."preco_unitario"
       FROM "Order_Product" op
       JOIN "Order_Product_Complement" opc ON opc."id_order_product" = op."id"
      WHERE op."id_order" = $1
      ORDER BY op."id", opc."id_complement"`,
    orderId
  );
}

/** O mesmo, para a sombra legada. "A" = Complement, "B" = Order_Product. */
function legadosPorLinha(orderId: number) {
  return prismaTest.$queryRawUnsafe<{ id_order_product: number; A: number }[]>(
    `SELECT op."id" AS id_order_product, j."A"
       FROM "Order_Product" op
       JOIN "_ComplementToOrder_Product" j ON j."B" = op."id"
      WHERE op."id_order" = $1
      ORDER BY op."id", j."A"`,
    orderId
  );
}

const contarNovas = async (idComplement: number) =>
  Number(
    (
      await prismaTest.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT COUNT(*)::bigint AS n FROM "Order_Product_Complement" WHERE "id_complement" = $1`,
        idComplement
      )
    )[0].n
  );

const contarLegadas = async (idComplement: number) =>
  Number(
    (
      await prismaTest.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT COUNT(*)::bigint AS n FROM "_ComplementToOrder_Product" WHERE "A" = $1`,
        idComplement
      )
    )[0].n
  );

describe("a venda de balcao grava a opcao nas DUAS tabelas", () => {
  beforeEach(async () => {
    falharNoEstoque = false;
    vezesNoEstoque = 0;
    opcoesVistasDentroDaTransacao = null;
    legadasVistasDentroDaTransacao = null;
    await limparEstoque();
  });

  it("id repetido grava UMA linha com quantidade 2 e o par legado", async () => {
    const { tenant, pix, lanche, opcao } = await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: pix.id,
      itens: [
        { productId: lanche.id, quantidade: 1, complementIds: [opcao.id, opcao.id] },
      ],
    });

    expect(res.statusCode).toBe(201);
    // O preco do balcao ja estava certo e continua: 20,00 + 2 x 2,50.
    expect(res.body.total).toBe("25.00");

    const novas = await opcoesNovas(res.body.id);
    expect(novas).toHaveLength(1);
    expect(novas[0].id_complement).toBe(opcao.id);
    expect(novas[0].quantidade).toBe(2);
    expect(novas[0].preco_unitario).toBe(2.5);

    // A SOMBRA LEGADA continua existindo: um par por opcao distinta. Sem ela
    // todo leitor ainda nao migrado — inclusive a comanda da cozinha —
    // mostraria a venda SEM OPCAO NENHUMA, em silencio.
    const legados = await paresLegados(res.body.id);
    expect(legados).toHaveLength(1);
    expect(legados[0].A).toBe(opcao.id);
  });

  it("preco congela: precoNoGrupo 0 grava preco_unitario 0", async () => {
    const { tenant, pix, lanche, opcaoGratis } = await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: pix.id,
      itens: [{ productId: lanche.id, quantidade: 1, complementIds: [opcaoGratis.id] }],
    });

    expect(res.statusCode).toBe(201);
    // O Cheddar custa R$ 4,00 na aba dele e ZERO neste grupo.
    expect(res.body.total).toBe("20.00");

    const novas = await opcoesNovas(res.body.id);
    expect(novas).toHaveLength(1);
    // Zero porque foi DECISAO, nao ausencia. Um `||` no lugar do `??` faria
    // a opcao gratuita congelar R$ 4,00 e o pedido deixar de fechar a conta.
    expect(novas[0].preco_unitario).toBe(0);
    expect(novas[0].quantidade).toBe(1);
  });

  it("quantidade e por unidade do produto", async () => {
    const { tenant, pix, lanche, opcao, pao, creme } = await cenario();

    // 2 lanches, cada um com 2 cremosinhos = QUATRO cremosinhos.
    const res = await vender(tenant.slug, {
      formaPagamentoId: pix.id,
      itens: [
        { productId: lanche.id, quantidade: 2, complementIds: [opcao.id, opcao.id] },
      ],
    });

    expect(res.statusCode).toBe(201);
    // (20,00 + 2 x 2,50) x 2
    expect(res.body.total).toBe("50.00");

    const linha = await prismaTest.order_Product.findFirstOrThrow({
      where: { id_order: res.body.id },
    });
    expect(linha.quantidade).toBe(2); // unidades DO PRODUTO

    const novas = await opcoesNovas(res.body.id);
    expect(novas).toHaveLength(1);
    // unidades DA OPCAO POR UNIDADE DO PRODUTO — o total da linha e 2 x 2.
    // Gravar 4 aqui faria a comanda pedir oito cremosinhos.
    expect(novas[0].quantidade).toBe(2);

    // E o estoque confirma os quatro: 2 x 100 g de pao, 4 x 10 g de creme.
    const movimentos = await prismaTest.stockMovement.findMany({
      where: { orderId: res.body.id },
    });
    const porInsumo = new Map(
      movimentos.map((m) => [m.insumoId, m.quantidade.toString()])
    );
    expect(porInsumo.get(pao.id)).toBe("-200");
    expect(porInsumo.get(creme.id)).toBe("-40");
  });

  /**
   * CADA OPCAO NA SUA LINHA — a venda de duas linhas.
   *
   * Todo o resto deste arquivo vende UMA linha com UMA opcao distinta. Com
   * uma linha so, "pendurar na linha certa" e "pendurar em qualquer linha"
   * sao a mesma coisa, e gravar so a primeira opcao da linha e indistinguivel
   * de gravar todas. Este teste existe para separar esses casos — e e por
   * causa deles que as linhas da venda nascem uma a uma dentro da transacao,
   * em vez de virem de um `create` aninhado cujo resultado nao da para mapear
   * de volta quando o mesmo produto aparece duas vezes.
   *
   * As DUAS linhas sao do MESMO produto, de proposito: so a quantidade as
   * distingue. Se as opcoes da segunda vierem penduradas na primeira, a
   * comanda manda a cozinha montar os dois lanches errados — e a suite fica
   * verde se ninguem amarrar opcao a linha.
   */
  it("venda de duas linhas: cada opcao fica pendurada na SUA linha", async () => {
    const { tenant, pix, lanche, opcao, opcaoGratis, opcaoBarbecue } =
      await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: pix.id,
      itens: [
        // Linha 1: DUAS opcoes distintas, uma delas 2x, e o produto 2x.
        {
          productId: lanche.id,
          quantidade: 2,
          complementIds: [opcao.id, opcao.id, opcaoGratis.id],
        },
        // Linha 2: o mesmo produto, OUTRA opcao, outra quantidade.
        { productId: lanche.id, quantidade: 1, complementIds: [opcaoBarbecue.id] },
      ],
    });

    expect(res.statusCode).toBe(201);
    // (20,00 + 2 x 2,50 + 0,00) x 2 + (20,00 + 1,50) = 50,00 + 21,50
    expect(res.body.total).toBe("71.50");

    const linhas = await prismaTest.order_Product.findMany({
      where: { id_order: res.body.id },
      orderBy: { id: "asc" },
    });
    expect(linhas).toHaveLength(2);
    const linha1 = linhas.find((l) => l.quantidade === 2)!;
    const linha2 = linhas.find((l) => l.quantidade === 1)!;
    expect(linha1).toBeDefined();
    expect(linha2).toBeDefined();
    expect(linha1.id).not.toBe(linha2.id);

    const novas = await opcoesPorLinha(res.body.id);
    const porOpcao = (a: { opcao: number }, b: { opcao: number }) => a.opcao - b.opcao;
    const novasDe = (idLinha: number) =>
      novas
        .filter((n) => n.id_order_product === idLinha)
        .map((n) => ({
          opcao: n.id_complement,
          quantidade: n.quantidade,
          preco: n.preco_unitario,
        }))
        .sort(porOpcao);

    // LINHA 1 tem as DUAS dela, cada uma com a sua quantidade e o seu preco
    // congelado — e NAO tem a opcao da linha 2.
    expect(novasDe(linha1.id)).toEqual(
      [
        { opcao: opcao.id, quantidade: 2, preco: 2.5 },
        { opcao: opcaoGratis.id, quantidade: 1, preco: 0 },
      ].sort(porOpcao)
    );
    // LINHA 2 tem a dela, e so a dela.
    // Atencao ao depurar: se o `INSERT` usar sempre o id da primeira linha,
    // quem morre primeiro e a asercao da LINHA 1 logo acima (ela recebe uma
    // terceira entrada, que e a opcao desta linha aqui). O teste para na
    // primeira falha, entao esta asercao nem chega a rodar nesse caso.
    expect(novasDe(linha2.id)).toEqual([
      { opcao: opcaoBarbecue.id, quantidade: 1, preco: 1.5 },
    ]);

    // A SOMBRA LEGADA tambem e por linha — um par por opcao distinta DAQUELA
    // linha. E o que a 2a via do balcao e a comanda ainda leem hoje.
    const legados = await legadosPorLinha(res.body.id);
    const legadosDe = (idLinha: number) =>
      legados
        .filter((l) => l.id_order_product === idLinha)
        .map((l) => l.A)
        .sort((a, b) => a - b);

    expect(legadosDe(linha1.id)).toEqual(
      [opcao.id, opcaoGratis.id].sort((a, b) => a - b)
    );
    expect(legadosDe(linha2.id)).toEqual([opcaoBarbecue.id]);
  });

  it("nada e gravado nas duas tabelas quando a validacao falha", async () => {
    const { tenant, pix, lanche, opcao } = await cenario();

    const pedidosAntes = await prismaTest.order.count({
      where: { id_tenant: tenant.id },
    });
    const novasAntes = await contarNovas(opcao.id);
    const legadasAntes = await contarLegadas(opcao.id);

    // 5 unidades da mesma opcao: fura o maximo do grupo (4) e o maximo por
    // opcao (2). A venda tem de parar ANTES de qualquer escrita.
    const res = await vender(tenant.slug, {
      formaPagamentoId: pix.id,
      itens: [
        {
          productId: lanche.id,
          quantidade: 1,
          complementIds: [opcao.id, opcao.id, opcao.id, opcao.id, opcao.id],
        },
      ],
    });

    expect(res.statusCode).toBe(400);
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      pedidosAntes
    );
    expect(await contarNovas(opcao.id)).toBe(novasAntes);
    expect(await contarLegadas(opcao.id)).toBe(legadasAntes);
  });

  /**
   * AS DUAS ESCRITAS ESTAO DENTRO DA TRANSACAO — e e so aqui que isso fica
   * provado.
   *
   * O teste acima e o caminho do 400: ele para ANTES de a transacao abrir,
   * entao nao distingue "escreveu dentro" de "escreveu depois". Quem movesse
   * o `INSERT` para depois do `$transaction`, ou trocasse o `connect` por um
   * `update` pos-commit, passaria em todos os outros deste arquivo: a venda
   * que explode no meio deixa as tabelas vazias de qualquer jeito.
   *
   * A unica leitura que separa os dois casos e a que acontece por DENTRO do
   * `tx`, no instante anterior ao erro — e e o mock de `aplicarMovimentos`
   * que a faz.
   */
  it("falha depois do insert nao deixa linha em nenhuma das duas tabelas", async () => {
    const { tenant, pix, lanche, opcao } = await cenario();

    const pedidosAntes = await prismaTest.order.count({
      where: { id_tenant: tenant.id },
    });

    falharNoEstoque = true;
    const res = await vender(tenant.slug, {
      formaPagamentoId: pix.id,
      itens: [
        { productId: lanche.id, quantidade: 1, complementIds: [opcao.id, opcao.id] },
      ],
    });

    expect(res.statusCode).toBe(500);
    // A falha tem de ser A NOSSA, e depois das duas escritas. Sem isto o
    // teste passa de graca em qualquer codigo que estoure antes de chegar
    // aqui — e ai nao afirma atomicidade nenhuma.
    expect(vezesNoEstoque).toBe(1);

    // AS DUAS JA EXISTIAM DENTRO DA TRANSACAO, lidas pelo proprio `tx`. Sao
    // estas duas asercoes que matam o INSERT pos-commit e o `update` legado
    // pos-commit; todo o resto do teste sobrevive aos dois.
    expect(opcoesVistasDentroDaTransacao).toBe(1);
    expect(legadasVistasDentroDaTransacao).toBe(1);

    // E o rollback levou tudo: nem venda, nem linha nas duas tabelas.
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      pedidosAntes
    );
    expect(await contarNovas(opcao.id)).toBe(0);
    expect(await contarLegadas(opcao.id)).toBe(0);
  });

  /**
   * A RESPOSTA NAO REPETE: uma entrada por opcao DISTINTA, com quantidade.
   *
   * A resposta saia com uma entrada por repeticao do id ("2x cremosinho" =
   * duas entradas). A quantidade e o TOTAL da opcao na linha — por unidade do
   * produto vezes as unidades do produto —, que e o numero que a nota
   * imprime. Duas linhas, produto 2x e opcao 2x: se a resposta contasse
   * entradas, ou somasse so um dos niveis, daria 2 em vez de 4.
   */
  it("a resposta e a listagem trazem uma entrada por opcao distinta, com quantidade", async () => {
    const { tenant, pix, lanche, opcao, opcaoGratis, opcaoBarbecue } =
      await cenario();

    const res = await vender(tenant.slug, {
      formaPagamentoId: pix.id,
      itens: [
        {
          productId: lanche.id,
          quantidade: 2,
          complementIds: [opcao.id, opcao.id, opcaoGratis.id],
        },
        { productId: lanche.id, quantidade: 1, complementIds: [opcaoBarbecue.id] },
      ],
    });
    expect(res.statusCode).toBe(201);

    const doNome = (a: { nome: string }, b: { nome: string }) =>
      a.nome.localeCompare(b.nome);
    const esperado = [
      [
        { nome: "Cheddar", quantidade: 2, preco: "0.00" },
        { nome: "Cremosinho", quantidade: 4, preco: "2.50" },
      ],
      [{ nome: "Barbecue", quantidade: 1, preco: "1.50" }],
    ];

    expect(res.body.itens.map((i: any) => [...i.opcoes].sort(doNome))).toEqual(esperado);

    // A reimpressao le o mesmo pedido pela listagem do dia e tem de sair igual.
    const lista = mockRes();
    await listarVendas({ params: { tenantSlug: tenant.slug }, query: {} } as any, lista);
    const venda = lista.body.vendas.find((v: any) => v.id === res.body.id);
    expect(venda.itens.map((i: any) => [...i.opcoes].sort(doNome))).toEqual(esperado);
  });
});
