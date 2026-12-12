import { describe, it, expect, beforeEach, vi } from "vitest";
import { prismaTest } from "../test/db";
import { createOrder, getOrderById } from "./orderController";
import { listarVendas } from "./balcaoController";
import { carregarPedidoParaNota } from "../services/impressao/pedidoParaNota";
import { ORIGEM_BALCAO } from "../services/balcao/vendaDeBalcao";
import { diaDoCaixa } from "../services/financeiro/periodo";

/**
 * DUAL-WRITE: a tabela nova E a junção antiga, na mesma transação.
 *
 * `Order_Product_Complement` guarda quantidade e preço congelado; a junção
 * implícita `_ComplementToOrder_Product` tem único em (A,B) e por isso "2x"
 * não cabe nela. A linha legada é uma SOMBRA SEM QUANTIDADE, um par por
 * linha: leitor legado conta a menos e re-precifica durante a janela, e isso
 * é esperado, não é bug. Gravar só na tabela nova faria todo leitor ainda não
 * migrado — inclusive a comanda da cozinha — mostrar o pedido SEM opção
 * nenhuma, em silêncio.
 */

/**
 * Interruptor para o teste de atomicidade.
 *
 * `aplicarMovimentos` roda DENTRO da transação, depois das duas escritas de
 * opção, e recebe o próprio `tx` como primeiro argumento. Isso o torna o
 * único ponto de onde dá para OLHAR o estado não-commitado: o mock conta a
 * linha nova por `tx`, guarda o número, e só então estoura. Sem essa leitura
 * o teste não distingue "escreveu dentro da transação" de "escreveu depois
 * dela" — nos dois casos a tabela acaba vazia quando a transação explode.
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
        const linhas = await tx.$queryRawUnsafe(
          `SELECT COUNT(*)::int AS n
             FROM "Order_Product_Complement" opc
             JOIN "Order_Product" op ON op."id" = opc."id_order_product"
            WHERE op."id_order" = $1`,
          orderId
        );
        opcoesVistasDentroDaTransacao = linhas[0].n;
        // A SOMBRA LEGADA tambem tem de estar visivel aqui dentro. Sem esta
        // segunda contagem, quem trocasse o `connect` do create por um
        // `update` depois do commit passaria no teste: a tabela acaba vazia
        // de qualquer jeito quando a transacao explode.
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
    res.body = body;
    return res;
  };
  return res;
}

const SLUG = "test-opcoes";

async function montar() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "C" },
  });
  const lanche = await prismaTest.product.create({
    data: { id_tenant: tenant.id, id_category: cat.id, nome: "X-Tudo", preco: 20 },
  });
  const cremosinho = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: cat.id,
      nome: "Cremosinho",
      preco: 2.5,
      isComplement: true,
    },
  });
  const cheddar = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: cat.id,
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
    data: { complementsId: grupo.id, productId: cremosinho.id, precoNoGrupo: null },
  });
  const opcao2 = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: cheddar.id, precoNoGrupo: null },
  });
  const forma = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
  });
  return { tenant, lanche, opcao, opcao2, forma };
}

async function pedir(tenantSlug: string, formaId: number, cart: any[]) {
  const res = mockRes();
  await createOrder(
    {
      params: { tenantSlug },
      body: {
        paymentMethodId: formaId,
        changeFor: 0,
        cupom: null,
        shippingValue: 0,
        tempo_estimado: 30,
        is_retirada: true,
        guestInfo: { nome: "A", email: "a@a.com", telefone: "1" },
        cart,
      },
      headers: {},
      app: { get: () => null },
    } as any,
    res
  );
  return res;
}

/** As linhas da tabela NOVA de um pedido. */
function opcoesNovas(orderId: number) {
  return prismaTest.$queryRawUnsafe<
    {
      id_complement: number;
      quantidade: number;
      preco_unitario: number;
    }[]
  >(
    `SELECT opc."id_complement", opc."quantidade", opc."preco_unitario"
       FROM "Order_Product_Complement" opc
       JOIN "Order_Product" op ON op."id" = opc."id_order_product"
      WHERE op."id_order" = $1
      ORDER BY opc."id_complement"`,
    orderId
  );
}

/** Os pares da junção LEGADA de um pedido. "A" = Complement, "B" = Order_Product. */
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

describe("createOrder grava a opção nas DUAS tabelas", () => {
  beforeEach(() => {
    falharNoEstoque = false;
    vezesNoEstoque = 0;
    opcoesVistasDentroDaTransacao = null;
  });

  // Teste 1 do adendo.
  it("payload no formato antigo [{id},{id}] cobra 2x e grava uma linha com quantidade 2", async () => {
    const { tenant, lanche, opcao, forma } = await montar();

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: lanche.id,
          selectedComplements: [{ id: opcao.id }, { id: opcao.id }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(201);

    // O NÚMERO QUE O CLIENTE PAGA. Afirmar só a linha gravada deixaria passar
    // o furo: os ids já chegam agrupados, então a soma das opções contaria o
    // Cremosinho UMA vez. 20,00 + 2 x 2,50 = 25,00.
    expect(res.body.preco).toBeCloseTo(25, 2);

    const novas = await opcoesNovas(res.body.id);
    expect(novas).toHaveLength(1);
    expect(novas[0].quantidade).toBe(2);
    expect(novas[0].preco_unitario).toBe(2.5);

    const legados = await paresLegados(res.body.id);
    expect(legados).toHaveLength(1);
    expect(legados[0].A).toBe(opcao.id);
  });

  // Teste 2 do adendo: os dois formatos convergem.
  it("payload no formato novo [{id, quantidade:2}] dá o mesmo resultado", async () => {
    const { tenant, lanche, opcao, forma } = await montar();

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: lanche.id,
          selectedComplements: [{ id: opcao.id, quantidade: 2 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(201);
    expect(res.body.preco).toBeCloseTo(25, 2);

    const novas = await opcoesNovas(res.body.id);
    expect(novas).toHaveLength(1);
    expect(novas[0].quantidade).toBe(2);
    expect(novas[0].preco_unitario).toBe(2.5);

    const legados = await paresLegados(res.body.id);
    expect(legados).toHaveLength(1);
    expect(legados[0].A).toBe(opcao.id);
  });

  // Teste 3 do adendo: a LINHA legada existe mesmo, um par por opção distinta.
  it("a junção legada tem o par de cada opção distinta", async () => {
    const { tenant, lanche, opcao, opcao2, forma } = await montar();

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: lanche.id,
          selectedComplements: [
            { id: opcao.id, quantidade: 2 },
            { id: opcao2.id, quantidade: 1 },
          ],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(201);

    const legados = await paresLegados(res.body.id);
    expect(legados.map((p) => p.A)).toEqual(
      [opcao.id, opcao2.id].sort((a, b) => a - b)
    );

    // A sombra legada não carrega quantidade: duas unidades do Cremosinho
    // viram UM par. É a degradação aceita (desenho §7.2).
    const novas = await opcoesNovas(res.body.id);
    expect(novas.map((n) => n.quantidade).reduce((a, b) => a + b, 0)).toBe(3);
    expect(legados).toHaveLength(2);
  });

  // Teste 4 do adendo: atomicidade.
  it("falha depois do insert não deixa linha em nenhuma das duas tabelas", async () => {
    const { tenant, lanche, opcao, forma } = await montar();

    // Uma ficha técnica faz o consumo existir, e aí aplicarMovimentos roda —
    // dentro da transação, depois das duas escritas de opção.
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: `Pão ${Date.now()}`, unidadeBase: "g" },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: tenant.id,
        productId: lanche.id,
        itens: { create: [{ insumoId: insumo.id, quantidade: 100 }] },
      },
    });

    const antes = await prismaTest.order.count({ where: { id_tenant: tenant.id } });

    falharNoEstoque = true;
    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: lanche.id,
          selectedComplements: [{ id: opcao.id, quantidade: 2 }],
        },
        qt: 1,
      },
    ]);

    expect(res.statusCode).toBe(500);
    // A falha tem de ser A NOSSA, e depois do insert. Sem isto o teste passa
    // de graça em qualquer código que estoure antes de chegar aqui — e aí não
    // afirma atomicidade nenhuma.
    expect(vezesNoEstoque).toBe(1);
    // A LINHA JÁ EXISTIA DENTRO DA TRANSAÇÃO, lida pelo próprio `tx` no
    // instante anterior ao erro. É esta asserção que separa "escreveu dentro
    // da transação" de "escreveu depois que ela voltou": um INSERT pós-commit
    // satisfaz todas as outras deste teste, porque a transação explode antes
    // de ele rodar e as tabelas ficam vazias do mesmo jeito.
    expect(opcoesVistasDentroDaTransacao).toBe(1);
    expect(legadasVistasDentroDaTransacao).toBe(1);
    expect(await prismaTest.order.count({ where: { id_tenant: tenant.id } })).toBe(
      antes
    );

    const sobrouNova = await prismaTest.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT COUNT(*)::bigint AS n FROM "Order_Product_Complement" opc
         WHERE opc."id_complement" = $1`,
      opcao.id
    );
    expect(Number(sobrouNova[0].n)).toBe(0);

    const sobrouLegada = await prismaTest.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT COUNT(*)::bigint AS n FROM "_ComplementToOrder_Product" WHERE "A" = $1`,
      opcao.id
    );
    expect(Number(sobrouLegada[0].n)).toBe(0);
  });

  // Teste 5 do adendo: o que pega a falha silenciosa.
  it("os leitores legados continuam vendo as opções de um pedido novo", async () => {
    const { tenant, lanche, opcao, forma } = await montar();

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: lanche.id,
          selectedComplements: [{ id: opcao.id, quantidade: 2 }],
        },
        qt: 1,
      },
    ]);
    expect(res.statusCode).toBe(201);
    const orderId: number = res.body.id;

    // 1) getOrderById — passa pelo include legado de `complements`.
    const resGet = mockRes();
    await getOrderById(
      { params: { id: String(orderId), tenantSlug: tenant.slug } } as any,
      resGet
    );
    expect(resGet.statusCode).toBe(200);
    expect(resGet.body.products[0].complements.length).toBeGreaterThan(0);

    // 2) A comanda da cozinha. É a que machuca: sem opção, a cozinha monta
    //    o lanche errado no único lugar onde ninguém olha uma tela.
    const nota = await carregarPedidoParaNota(tenant.id, orderId);
    expect(nota).not.toBeNull();
    expect(nota!.itens[0].opcoes.length).toBeGreaterThan(0);

    // 3) Fechamento do dia / 2ª via do balcão.
    const pedido = await prismaTest.order.update({
      where: { id: orderId },
      data: { origem: ORIGEM_BALCAO },
    });
    const resBalcao = mockRes();
    await listarVendas(
      {
        params: { tenantSlug: tenant.slug },
        query: { dia: diaDoCaixa(pedido.dataHora_order) },
      } as any,
      resBalcao
    );
    const venda = resBalcao.body.vendas.find((v: any) => v.id === orderId);
    expect(venda).toBeDefined();
    expect(venda.itens[0].opcoes.length).toBeGreaterThan(0);
  });

  /**
   * OS DOIS NÍVEIS DE `quantidade`, SEPARADOS.
   *
   * Todo o resto deste arquivo usa `qt: 1`, e aí `item.qt`, `sc.quantidade` e
   * `item.qt * sc.quantidade` dão o mesmo número: trocar um pelo outro não
   * quebra nada. Este teste é o único lugar onde os três são distinguíveis —
   * e ele é também o único do repositório que afirma quanto insumo o
   * `createOrder` baixa (o `orderController.estoque.test.ts` chama
   * `consumoDoCarrinho` e `aplicarMovimentos` direto, sem passar pelo
   * controller).
   *
   * 2 lanches, cada um com 2 cremosinhos = 2 lanches e QUATRO cremosinhos.
   */
  it("qt 2 com opção quantidade 2: estoque, as duas colunas e o total", async () => {
    const { tenant, lanche, opcao, forma } = await montar();

    const pao = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: `Pão ${Date.now()}`, unidadeBase: "g" },
    });
    const creme = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: `Creme ${Date.now()}`, unidadeBase: "g" },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: tenant.id,
        productId: lanche.id,
        itens: { create: [{ insumoId: pao.id, quantidade: 100 }] },
      },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: tenant.id,
        // A ficha da OPÇÃO: `Complement.productId` é um Product como outro
        // qualquer, e é dele que sai o consumo do adicional.
        productId: opcao.productId,
        itens: { create: [{ insumoId: creme.id, quantidade: 10 }] },
      },
    });

    const res = await pedir(tenant.slug, forma.id, [
      {
        product: {
          id: lanche.id,
          selectedComplements: [{ id: opcao.id, quantidade: 2 }],
        },
        qt: 2,
      },
    ]);

    expect(res.statusCode).toBe(201);

    // (a) ESTOQUE. 2 lanches x 100 g de pão; 2 lanches x 2 cremosinhos x 10 g.
    const movPao = await prismaTest.stockMovement.findMany({
      where: { insumoId: pao.id },
    });
    expect(movPao).toHaveLength(1);
    expect(movPao[0].quantidade.toString()).toBe("-200");

    const movCreme = await prismaTest.stockMovement.findMany({
      where: { insumoId: creme.id },
    });
    expect(movCreme).toHaveLength(1);
    // -40, e não -20: a quantidade da opção multiplica a do produto. Baixar
    // -20 tira do estoque da loja metade do creme que a cozinha gastou.
    expect(movCreme[0].quantidade.toString()).toBe("-40");

    // (b) AS DUAS COLUNAS `quantidade`, cada uma no seu nível.
    const linha = await prismaTest.order_Product.findFirstOrThrow({
      where: { id_order: res.body.id },
    });
    expect(linha.quantidade).toBe(2); // unidades DO PRODUTO

    const novas = await opcoesNovas(res.body.id);
    expect(novas).toHaveLength(1);
    // unidades DA OPÇÃO POR UNIDADE DO PRODUTO — são 4 cremosinhos no total.
    expect(novas[0].quantidade).toBe(2);
    expect(novas[0].preco_unitario).toBe(2.5);

    // (c) O TOTAL COBRADO: (20,00 + 2 x 2,50) x 2 = 50,00.
    expect(res.body.preco).toBeCloseTo(50, 2);
  });
});
