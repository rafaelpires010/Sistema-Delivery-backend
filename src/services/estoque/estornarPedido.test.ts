import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { estornarPedido } from "./estornarPedido";
import { reconciliar } from "./reconciliacao";

const D = (n: string | number) => new Prisma.Decimal(n);

/** Venda de 350 atravessando dois lotes: 200 @ 0,20 (vence antes) e 150 @ 0,10. */
async function vendaEmDoisLotes() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  const fp = await prismaTest.formasPagamento.create({
    data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId: tenant.id },
  });
  const order = await prismaTest.order.create({
    data: { id_tenant: tenant.id, formaPagamentoId: fp.id, troco: 0,
            shippingPrice: 0, preco: 70, subtotal: 70, status: "preparing",
            origem: "DELIVERY", tempo_estimado: 30 },
  });

  // lote que vence DEPOIS, criado primeiro
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(300), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
    }], { tenantId: tenant.id }));
  // lote que vence ANTES
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(200), tipo: "ENTRADA_COMPRA",
      custoUnitario: D("0.20"), validade: new Date("2026-09-01"),
    }], { tenantId: tenant.id }));
  // venda: esgota o de 200 e tira 150 do de 300
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(-350), tipo: "SAIDA_VENDA",
    }], { tenantId: tenant.id, orderId: order.id }));

  return { tenantId: tenant.id, insumoId: insumo.id, orderId: order.id };
}

/** Só os lotes reais — o lote virtual (semOrigem: true) não é o que este
 * teste quer inspecionar, e é criado eagerly por travarLotesDoInsumo no
 * primeiro movimento do insumo (ver aplicarMovimentos.ts). */
async function saldoPorLote(insumoId: number) {
  const lotes = await prismaTest.stockLote.findMany({
    where: { insumoId, semOrigem: false }, orderBy: { id: "asc" },
  });
  return lotes.map((l) => l.quantidade.toString());
}

describe("estornarPedido com lotes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("devolve a CADA lote original, com o custo daquele lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    expect(await saldoPorLote(insumoId)).toEqual(["150", "0"]);

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estornos = await prismaTest.stockMovement.findMany({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" }, orderBy: { id: "asc" },
    });
    expect(estornos).toHaveLength(2);
    expect(estornos.every((e) => e.loteId !== null)).toBe(true);
    // cada estorno carrega o custo do lote que foi consumido
    expect(estornos.map((e) => e.custoUnitario.toFixed(2)).sort())
      .toEqual(["0.10", "0.20"]);
    // os dois lotes voltam ao saldo anterior a venda
    expect(await saldoPorLote(insumoId)).toEqual(["300", "200"]);
  });

  it("usa o custo da linha original, nao o custo atual do lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    // compra nova, custo bem diferente, DEPOIS da venda, e no MESMO
    // lote-alvo do estorno: custoUnitario e imutavel apos a criacao do
    // lote (aplicarEmLote nunca reescreve StockLote.custoUnitario), entao
    // uma compra posterior nao pode mudar o custo de um lote existente —
    // ela so cria um lote novo. Por isso a unica forma de checar esta
    // alegacao de verdade e comparar contra o custo ORIGINAL de cada
    // lote consumido, nao contra um valor arbitrario que nunca poderia
    // aparecer de qualquer forma.
    const lotesOriginais = await prismaTest.stockLote.findMany({
      where: { insumoId, semOrigem: false }, orderBy: { id: "asc" },
    });
    const custosOriginais = lotesOriginais.map((l) => l.custoUnitario.toFixed(2)).sort();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.90"), validade: new Date("2027-01-01"),
      }], { tenantId }));

    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));

    const estornos = await prismaTest.stockMovement.findMany({
      where: { orderId, tipo: "ESTORNO_CANCELAMENTO" },
    });
    // o custo de cada estorno bate com o custo ORIGINAL do lote que a
    // venda consumiu (0,10 e 0,20) — nao com 0,90, o custo da compra
    // posterior, que estornar ao valor novo inventariaria como lucro.
    expect(estornos.map((e) => e.custoUnitario.toFixed(2)).sort())
      .toEqual(custosOriginais);
  });

  it("segundo estorno viola a constraint por lote", async () => {
    const { tenantId, insumoId, orderId } = await vendaEmDoisLotes();
    await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    const depoisDoPrimeiro = await saldoPorLote(insumoId);

    let erro: unknown;
    try {
      await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    } catch (e) { erro = e; }

    expect(erro).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((erro as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
    // nada aplicado pela metade
    expect(await saldoPorLote(insumoId)).toEqual(depoisDoPrimeiro);
  });

  it("pedido sem movimento de venda nao faz nada", async () => {
    const { tenantId } = await vendaEmDoisLotes();
    const fp = await prismaTest.formasPagamento.findFirstOrThrow();
    const vazio = await prismaTest.order.create({
      data: { id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
              shippingPrice: 0, preco: 0, subtotal: 0, status: "preparing",
              origem: "DELIVERY", tempo_estimado: 30 },
    });

    await prismaTest.$transaction((tx) => estornarPedido(tx, vazio.id, tenantId));

    expect(await prismaTest.stockMovement.count({ where: { orderId: vazio.id } })).toBe(0);
  });
});

/**
 * Reproduz um pedido cujo ciclo INTEIRO (venda + UM cancelamento) aconteceu
 * ANTES da migração de lote existir: entrada, saída e estorno com loteId
 * NULL, exatamente como aplicarMovimentos nunca escreveria hoje (o razão é
 * append-only, então isto é o único jeito honesto de simular o estado —
 * escrever as linhas direto, como a era pré-lote fazia, sem passar por
 * aplicarMovimentos nem pela migração).
 *
 * O bridge StockLote (quantidadeInicial = quantidade = saldo da era
 * pré-lote) replica o que prisma/migrations/20260827115615_estoque_lote
 * faria para um Stock com saldo != 0 no momento da migração — sem ele, o
 * cenário teria uma divergência de nível INSUMO desde o início, que não é
 * o que este teste quer provar.
 */
async function pedidoJaCanceladoAntesDoLote() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque-prelote" }, update: {},
    create: { slug: "test-estoque-prelote", nome: "T", main_color: "#000", OnClose: false },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Presunto", unidadeBase: "g" },
  });
  const fp = await prismaTest.formasPagamento.create({
    data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId: tenant.id },
  });
  // status "cancelled": é o estado em que o pedido fica depois do
  // cancelamento pré-lote já registrado no ledger abaixo.
  const order = await prismaTest.order.create({
    data: { id_tenant: tenant.id, formaPagamentoId: fp.id, troco: 0,
            shippingPrice: 0, preco: 70, subtotal: 70, status: "cancelled",
            origem: "DELIVERY", tempo_estimado: 30 },
  });

  await prismaTest.stock.create({
    data: { tenantId: tenant.id, insumoId: insumo.id, quantidade: D(1000) },
  });
  await prismaTest.stockLote.create({
    data: { tenantId: tenant.id, insumoId: insumo.id, quantidadeInicial: D(1000),
            quantidade: D(1000), custoUnitario: D("0.05"), semOrigem: false },
  });
  await prismaTest.stockMovement.create({
    data: { tenantId: tenant.id, insumoId: insumo.id, tipo: "ENTRADA_COMPRA",
            quantidade: D(1000), custoUnitario: D("0.05"), saldoApos: D(1000) },
  });
  await prismaTest.stockMovement.create({
    data: { tenantId: tenant.id, insumoId: insumo.id, tipo: "SAIDA_VENDA",
            quantidade: D(-500), custoUnitario: D("0.05"), saldoApos: D(500),
            orderId: order.id },
  });
  await prismaTest.stockMovement.create({
    data: { tenantId: tenant.id, insumoId: insumo.id, tipo: "ESTORNO_CANCELAMENTO",
            quantidade: D(500), custoUnitario: D("0.05"), saldoApos: D(1000),
            orderId: order.id },
  });

  return { tenantId: tenant.id, insumoId: insumo.id, orderId: order.id };
}

describe("estornarPedido em pedido pré-lote já cancelado uma vez", () => {
  beforeEach(async () => { await limparEstoque(); });

  /**
   * Reproduz literalmente o achado do review (Important 1): um pedido
   * pré-lote, cujo cancelamento original também é pré-lote (loteId NULL
   * nas duas pontas), é reaberto (descancelado por fora — não é isto que
   * este teste exercita) e cancelado de novo hoje. O SEGUNDO estornarPedido
   * é essa "cancelada de novo".
   *
   * CONTRA O CÓDIGO SEM A CORREÇÃO (loteId: v.loteId ?? undefined, sem
   * stock_movement_pedido_unico), este teste teria reportado: nenhum erro
   * lançado (a promise resolve), Stock subindo para 1500 (crédito
   * duplicado) e reconciliar() devolvendo [] mesmo assim — a corrupção
   * "íntegra" que dá nome ao achado. Verificado empiricamente rodando
   * exatamente este cenário (script ad-hoc, não commitado) contra o código
   * antes desta correção: erro undefined, Stock 1500, duas linhas
   * ESTORNO_CANCELAMENTO para o mesmo pedido (uma loteId null, outra
   * loteId do lote virtual) — a mesma assinatura do relato do review.
   */
  it("o segundo estorno falha com P2002, nao credita o estoque duas vezes", async () => {
    const { tenantId, insumoId, orderId } = await pedidoJaCanceladoAntesDoLote();

    const antes = await prismaTest.stock.findUniqueOrThrow({ where: { insumoId } });
    expect(antes.quantidade.toString()).toBe("1000");
    expect(await reconciliar(tenantId)).toEqual([]);

    let erro: unknown;
    try {
      await prismaTest.$transaction((tx) => estornarPedido(tx, orderId, tenantId));
    } catch (e) { erro = e; }

    expect(erro).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((erro as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");

    // nada creditado: nem a metade de um novo estorno, nem o estoque.
    const depois = await prismaTest.stock.findUniqueOrThrow({ where: { insumoId } });
    expect(depois.quantidade.toString()).toBe("1000");
    expect(
      await prismaTest.stockMovement.count({
        where: { orderId, tipo: "ESTORNO_CANCELAMENTO" },
      })
    ).toBe(1); // só o histórico pré-lote — a tentativa nova não gravou nada
    expect(await reconciliar(tenantId)).toEqual([]);
  });

  /**
   * A MESMA venda pré-lote, mas SEM nenhum estorno histórico — a "primeira"
   * reversão de verdade acontece hoje. Prova que o caminho comum (nunca
   * antes cancelado) continua funcionando: credita o estoque uma vez,
   * grava loteId NULL (espelhando a venda), e uma SEGUNDA tentativa (o
   * padrão cancelar->descancelar->cancelar de novo, inteiramente hoje)
   * também colide — não só o caso com histórico pré-migração.
   */
  it("primeira reversao de uma venda pre-lote nunca cancelada credita uma vez; a segunda colide", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque-prelote2" }, update: {},
      create: { slug: "test-estoque-prelote2", nome: "T", main_color: "#000", OnClose: false },
    });
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Bacon", unidadeBase: "g" },
    });
    const fp = await prismaTest.formasPagamento.create({
      data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId: tenant.id },
    });
    const order = await prismaTest.order.create({
      data: { id_tenant: tenant.id, formaPagamentoId: fp.id, troco: 0,
              shippingPrice: 0, preco: 70, subtotal: 70, status: "preparing",
              origem: "DELIVERY", tempo_estimado: 30 },
    });
    await prismaTest.stock.create({
      data: { tenantId: tenant.id, insumoId: insumo.id, quantidade: D(500) },
    });
    await prismaTest.stockLote.create({
      data: { tenantId: tenant.id, insumoId: insumo.id, quantidadeInicial: D(500),
              quantidade: D(500), custoUnitario: D("0.08"), semOrigem: false },
    });
    await prismaTest.stockMovement.create({
      data: { tenantId: tenant.id, insumoId: insumo.id, tipo: "ENTRADA_COMPRA",
              quantidade: D(1000), custoUnitario: D("0.08"), saldoApos: D(1000) },
    });
    await prismaTest.stockMovement.create({
      data: { tenantId: tenant.id, insumoId: insumo.id, tipo: "SAIDA_VENDA",
              quantidade: D(-500), custoUnitario: D("0.08"), saldoApos: D(500),
              orderId: order.id },
    });

    await prismaTest.$transaction((tx) => estornarPedido(tx, order.id, tenant.id));

    const primeiroEstorno = await prismaTest.stockMovement.findFirstOrThrow({
      where: { orderId: order.id, tipo: "ESTORNO_CANCELAMENTO" },
    });
    expect(primeiroEstorno.loteId).toBeNull();
    expect(
      (await prismaTest.stock.findUniqueOrThrow({ where: { insumoId: insumo.id } }))
        .quantidade.toString()
    ).toBe("1000");
    expect(await reconciliar(tenant.id)).toEqual([]);

    let erro: unknown;
    try {
      await prismaTest.$transaction((tx) => estornarPedido(tx, order.id, tenant.id));
    } catch (e) { erro = e; }
    expect(erro).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((erro as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
    expect(
      (await prismaTest.stock.findUniqueOrThrow({ where: { insumoId: insumo.id } }))
        .quantidade.toString()
    ).toBe("1000");
  });
});
