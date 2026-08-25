import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";

const D = (n: string | number) => new Prisma.Decimal(n);

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" },
    update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { tenantId: tenant.id, queijoId: queijo.id };
}

describe("aplicarMovimentos", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("cria o saldo na primeira entrada e grava o razão", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
        { tenantId })
    );

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("1000");
    expect(saldo!.custoMedio.toFixed(2)).toBe("0.05");

    const movs = await prismaTest.stockMovement.findMany();
    expect(movs).toHaveLength(1);
    expect(movs[0].saldoApos.toString()).toBe("1000");
  });

  it("entrada sem custoUnitario é rejeitada (não valoriza estoque a zero silenciosamente)", async () => {
    const { tenantId, queijoId } = await cenario();

    await expect(
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx,
          [{ insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA" }],
          { tenantId }))
    ).rejects.toThrow(/exige custoUnitario/);

    // Nem o Stock nem o razão devem ter sido criados: rejeição total, não parcial.
    expect(await prismaTest.stock.count()).toBe(0);
    expect(await prismaTest.stockMovement.count()).toBe(0);
  });

  it("saída leva o saldo a NEGATIVO sem lançar erro", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
        { tenantId })
    );

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("-400");
  });

  it("saída NÃO altera o custo médio", async () => {
    const { tenantId, queijoId } = await cenario();
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
        { tenantId }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: queijoId, quantidade: D(-200), tipo: "SAIDA_VENDA" }],
        { tenantId }));

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("800");
    expect(saldo!.custoMedio.toFixed(2)).toBe("0.05");
  });

  it("rollback da transação não deixa movimento órfão", async () => {
    const { tenantId, queijoId } = await cenario();

    await expect(
      prismaTest.$transaction(async (tx) => {
        await aplicarMovimentos(tx,
          [{ insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
          { tenantId });
        throw new Error("aborta de propósito");
      })
    ).rejects.toThrow("aborta de propósito");

    expect(await prismaTest.stockMovement.count()).toBe(0);
    expect(await prismaTest.stock.count()).toBe(0);
  });

  it("recusa o segundo estorno do mesmo pedido (constraint única P2002) e não altera o saldo pela metade", async () => {
    const { tenantId, queijoId } = await cenario();
    const order = await criarPedidoMinimo(tenantId);

    const estornar = () =>
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx,
          [{ insumoId: queijoId, quantidade: D(400), tipo: "ESTORNO_CANCELAMENTO", custoUnitario: D("0.05") }],
          { tenantId, orderId: order.id }));

    await estornar();

    const saldoPosPrimeiro = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldoPosPrimeiro!.quantidade.toString()).toBe("400");

    // Asserção específica: precisa ser a violação da constraint única
    // (orderId, insumoId, tipo), não qualquer erro — um .rejects.toThrow()
    // sem argumento passaria até com um timeout de transação.
    let erro: unknown;
    try {
      await estornar();
    } catch (e) {
      erro = e;
    }
    expect(erro).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((erro as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");

    expect(await prismaTest.stockMovement.count()).toBe(1);

    // O segundo estorno não passou pela metade: o saldo continua exatamente
    // no valor deixado pelo primeiro, não em 800 nem em outro intermediário.
    const saldoFinal = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldoFinal!.quantidade.toString()).toBe("400");
  });

  it("escreve em ordem crescente de insumoId", async () => {
    const { tenantId, queijoId } = await cenario();
    const outro = await prismaTest.insumo.create({
      data: { tenantId, nome: "Caixa", unidadeBase: "un" },
    });

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [
        { insumoId: outro.id,  quantidade: D(-1),   tipo: "SAIDA_VENDA" },
        { insumoId: queijoId,  quantidade: D(-400), tipo: "SAIDA_VENDA" },
      ], { tenantId }));

    const movs = await prismaTest.stockMovement.findMany({ orderBy: { id: "asc" } });
    expect(movs.map((m) => m.insumoId)).toEqual(
      [queijoId, outro.id].sort((a, b) => a - b)
    );
  });

  it("duas transações concorrentes no mesmo insumo não perdem update (FOR UPDATE trava a linha)", async () => {
    const { tenantId, queijoId } = await cenario();

    // Saldo inicial de 1000g, criado diretamente (não via aplicarMovimentos)
    // para que o razão, ao final, contenha só os dois movimentos concorrentes
    // — isso deixa a invariante SUM(razão) == saldo simples de conferir.
    await prismaTest.stock.create({
      data: { tenantId, insumoId: queijoId, quantidade: D(1000), custoMedio: D("0.05") },
    });

    // Duas transações concorrentes, cada uma tirando 400g. Sem o
    // FOR UPDATE do passo 2, ambas leem saldo=1000 sob READ COMMITTED,
    // calculam 600 cada, e a segunda escrita sobrescreve a primeira
    // (lost update) — o saldo final ficaria 600 em vez de 200.
    //
    // orderId fica nulo nas duas (não undefined-por-omissão, o mesmo
    // efeito): Postgres nunca considera dois NULLs iguais, então
    // @@unique([orderId, insumoId, tipo]) não barra a segunda escrita —
    // isso testa a trava de concorrência, não a idempotência.
    await Promise.all([
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx,
          [{ insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
          { tenantId })),
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx,
          [{ insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA" }],
          { tenantId })),
    ]);

    const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijoId } });
    expect(saldo!.quantidade.toString()).toBe("200");

    const movs = await prismaTest.stockMovement.findMany({ where: { insumoId: queijoId } });
    const somaMovimentos = movs.reduce((acc, m) => acc.add(m.quantidade), D(0));
    expect(somaMovimentos.toString()).toBe("-800");
    // A invariante: saldo inicial + soma do razão == saldo materializado.
    expect(D(1000).add(somaMovimentos).toString()).toBe(saldo!.quantidade.toString());
  });
});

/** Pedido mínimo válido, só para ter um orderId real para a FK. */
async function criarPedidoMinimo(tenantId: number) {
  const fp = await prismaTest.formasPagamento.create({
    data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId },
  });
  return prismaTest.order.create({
    data: {
      id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
      shippingPrice: 0, preco: 10, subtotal: 10,
      status: "preparing", origem: "DELIVERY", tempo_estimado: 30,
    },
  });
}
