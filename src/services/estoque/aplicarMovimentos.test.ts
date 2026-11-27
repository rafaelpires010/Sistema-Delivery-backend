import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos, travarLotesDoInsumo } from "./aplicarMovimentos";

const D = (n: string | number) => new Prisma.Decimal(n);

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  return { tenantId: tenant.id, queijoId: queijo.id };
}

async function saldoInsumo(insumoId: number) {
  const s = await prismaTest.stock.findUnique({ where: { insumoId } });
  return s?.quantidade.toString() ?? null;
}

describe("aplicarMovimentos com lotes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("entrada CRIA um lote, nao soma em lote existente", async () => {
    const { tenantId, queijoId } = await cenario();

    for (const custo of ["0.04", "0.06"]) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(1000),
          tipo: "ENTRADA_COMPRA", custoUnitario: D(custo),
        }], { tenantId }));
    }

    // travarLotesDoInsumo garante o lote virtual (qtd 0) em TODO movimento,
    // inclusive entrada - é o que fecha o lost-update do agregado (fix 1).
    // Os dois reais são o que este teste quer verificar; filtra o virtual.
    const lotes = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId, semOrigem: false }, orderBy: { id: "asc" },
    });
    expect(lotes).toHaveLength(2);
    expect(lotes.map((l) => l.custoUnitario.toFixed(2))).toEqual(["0.04", "0.06"]);
    expect(await saldoInsumo(queijoId)).toBe("2000");

    const virtuais = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtuais).toHaveLength(1);
    expect(virtuais[0].quantidade.toString()).toBe("0");
  });

  it("saida ATRAVESSA lotes em ordem FEFO, um movimento por lote", async () => {
    const { tenantId, queijoId } = await cenario();

    // lote que vence depois, criado primeiro
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(300), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
      }], { tenantId }));
    // lote que vence antes
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(200), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.20"), validade: new Date("2026-09-01"),
      }], { tenantId }));

    const [loteQueVenceDepois, loteQueVenceAntes] = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId, semOrigem: false },
      orderBy: { id: "asc" },
    });

    // consome 350: esgota o de 200 (vence antes) e tira 150 do de 300
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-350), tipo: "SAIDA_VENDA",
      }], { tenantId }));

    const saidas = await prismaTest.stockMovement.findMany({
      where: { insumoId: queijoId, tipo: "SAIDA_VENDA" },
      orderBy: { id: "asc" },
    });
    expect(saidas).toHaveLength(2);
    // primeiro o lote que vence antes, ao custo DELE
    expect(saidas[0].quantidade.toString()).toBe("-200");
    expect(saidas[0].custoUnitario.toFixed(2)).toBe("0.20");
    expect(saidas[1].quantidade.toString()).toBe("-150");
    expect(saidas[1].custoUnitario.toFixed(2)).toBe("0.10");
    // o loteId de cada saida aponta para o lote correto
    expect(saidas[0].loteId).toBe(loteQueVenceAntes.id);
    expect(saidas[1].loteId).toBe(loteQueVenceDepois.id);
    // saldoApos e o agregado DEPOIS de cada escrita
    expect(saidas.map((s) => s.saldoApos.toString())).toEqual(["300", "150"]);
    expect(await saldoInsumo(queijoId)).toBe("150");
  });

  it("saida sem cobertura cria o lote virtual UMA vez e vai a negativo", async () => {
    const { tenantId, queijoId } = await cenario();

    for (let i = 0; i < 2; i++) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(-100), tipo: "SAIDA_VENDA",
        }], { tenantId }));
    }

    const virtuais = await prismaTest.stockLote.findMany({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtuais).toHaveLength(1);
    expect(virtuais[0].quantidade.toString()).toBe("-200");
    expect(await saldoInsumo(queijoId)).toBe("-200");
  });

  it("compra posterior NAO abate o lote virtual", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA",
      }], { tenantId }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(1000),
        tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      }], { tenantId }));

    const virtual = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    // permanece negativo: esconder isso apagaria a evidencia da venda sem cobertura
    expect(virtual.quantidade.toString()).toBe("-400");
    expect(await saldoInsumo(queijoId)).toBe("600");
  });

  it("ajuste POSITIVO vai para o lote virtual", async () => {
    const { tenantId, queijoId } = await cenario();

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(500), tipo: "AJUSTE_INVENTARIO",
        custoUnitario: D(0),
      }], { tenantId, motivo: "contagem" }));

    const virtual = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtual.quantidade.toString()).toBe("500");
    expect(virtual.validade).toBeNull();
  });

  it("virtual participa do FEFO E recebe a sobra no mesmo movimento, sem duplicar loteId", async () => {
    const { tenantId, queijoId } = await cenario();

    // real: 50 unidades. virtual: 30 (positivo, via ajuste).
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(50), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.10"), validade: new Date("2026-10-01"),
      }], { tenantId }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(30), tipo: "AJUSTE_INVENTARIO",
        custoUnitario: D(0),
      }], { tenantId, motivo: "contagem" }));

    // vende 100 COM orderId real: o Postgres nao compara NULLs em indice
    // unico, entao so um orderId de verdade expoe o bug do finding 2. Sem a
    // agregacao por lote do fix, isto geraria duas linhas de StockMovement
    // para o mesmo loteId (virtual) sob o mesmo orderId+tipo e violaria
    // @@unique([orderId, insumoId, tipo, loteId]) - a promise rejeitaria
    // com P2002 em vez de resolver.
    const fp = await prismaTest.formasPagamento.create({
      data: { nome: "Dinheiro", tipo: "DINHEIRO", tenantId },
    });
    const order = await prismaTest.order.create({
      data: { id_tenant: tenantId, formaPagamentoId: fp.id, troco: 0,
              shippingPrice: 0, preco: 0, subtotal: 0, status: "preparing",
              origem: "DELIVERY", tempo_estimado: 30 },
    });
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-100), tipo: "SAIDA_VENDA",
      }], { tenantId, orderId: order.id }));

    const saidas = await prismaTest.stockMovement.findMany({
      where: { insumoId: queijoId, tipo: "SAIDA_VENDA" },
      orderBy: { id: "asc" },
    });
    // uma linha para o real (esgotado), uma so para o virtual (FEFO + sobra
    // acumulados), nunca duas para o mesmo loteId
    expect(saidas).toHaveLength(2);
    expect(new Set(saidas.map((s) => s.loteId)).size).toBe(2);
    expect(saidas[0].quantidade.toString()).toBe("-50");
    expect(saidas[1].quantidade.toString()).toBe("-50"); // -30 (FEFO) + -20 (sobra)

    const virtualDepois = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    expect(virtualDepois.quantidade.toString()).toBe("-20"); // 30 - 50
    expect(await saldoInsumo(queijoId)).toBe("-20"); // 0 (real) + -20 (virtual)
  });

  it("entrada sem custoUnitario e rejeitada com mensagem clara", async () => {
    const { tenantId, queijoId } = await cenario();
    await expect(
      prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(100), tipo: "ENTRADA_COMPRA",
        }], { tenantId }))
    ).rejects.toThrow(/exige custoUnitario/);
  });

  it("rollback nao deixa lote nem movimento orfao", async () => {
    const { tenantId, queijoId } = await cenario();
    await expect(
      prismaTest.$transaction(async (tx) => {
        await aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(1000),
          tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
        }], { tenantId });
        throw new Error("aborta de proposito");
      })
    ).rejects.toThrow("aborta de proposito");

    expect(await prismaTest.stockLote.count()).toBe(0);
    expect(await prismaTest.stockMovement.count()).toBe(0);
    expect(await prismaTest.stock.count()).toBe(0);
  });

  it("duas transacoes concorrentes no mesmo insumo multi-lote nao perdem update", async () => {
    const { tenantId, queijoId } = await cenario();
    for (const v of ["2026-09-01", "2026-10-01"]) {
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijoId, quantidade: D(300), tipo: "ENTRADA_COMPRA",
          custoUnitario: D("0.05"), validade: new Date(v),
        }], { tenantId }));
    }

    const sair = () => prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-400), tipo: "SAIDA_VENDA",
      }], { tenantId }), { timeout: 15000 });

    await Promise.all([sair(), sair()]);

    // 600 - 800 = -200: sobra no virtual
    expect(await saldoInsumo(queijoId)).toBe("-200");
    const soma = await prismaTest.$queryRawUnsafe<{ total: string }[]>(`
      SELECT COALESCE(SUM(quantidade),0)::text AS total
      FROM "StockMovement" WHERE "insumoId" = ${queijoId}
    `);
    expect(soma[0].total).toBe("-200.000000");
  });

  it("virtual legado com custo != 0: fatia coberta pelo FEFO pondera com o custo dele, sobra a 0 (nao 0 liso)", async () => {
    const { tenantId, queijoId } = await cenario();

    // real: 100g @ 0.10, COM validade -> sai primeiro no FEFO (empate por id
    // sozinho colocaria o virtual, criado por travarLotesDoInsumo antes
    // deste lote real, na frente).
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(100), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.10"), validade: new Date("2026-12-01"),
      }], { tenantId }));

    // ajuste positivo ativa o virtual com 50g (custo do ajuste nao grava em
    // StockLote.custoUnitario - so no razao - entao o campo continua 0 aqui).
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(50), tipo: "AJUSTE_INVENTARIO", custoUnitario: D(0),
      }], { tenantId, motivo: "contagem" }));

    // Simula um lote virtual LEGADO de migracao (migracaoLote.ts fase 2),
    // que pode preservar um custoUnitario historico != 0 no proprio
    // StockLote - algo que o codigo normal, pos-rewrite, nunca produz por
    // si so (aplicarEmLote so escreve quantidade, nunca custoUnitario, no
    // lote). Escreve isso direto para reproduzir o cenario do achado Minor.
    const virtual = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijoId, semOrigem: true },
    });
    await prismaTest.stockLote.update({
      where: { id: virtual.id },
      data: { custoUnitario: D("0.30") },
    });

    // consome 200: esgota o real (100, ao custo dele) e o virtual (50, ao
    // custo legado 0.30) - e ainda faltam 50, que vao ao proprio virtual
    // SEM cobertura, a custo 0. As duas fatias do virtual (50 cobertos +
    // 50 descobertos) colapsam numa unica linha de StockMovement (mesmo
    // loteId): o teste é que o custo dessa linha seja a MEDIA das duas
    // fatias (0.15), nao 0 liso sobrescrevendo o custo real da fatia
    // coberta.
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(-200), tipo: "SAIDA_VENDA",
      }], { tenantId }));

    const saidaVirtual = await prismaTest.stockMovement.findFirstOrThrow({
      where: { insumoId: queijoId, tipo: "SAIDA_VENDA", loteId: virtual.id },
    });
    // -50 (FEFO, ao custo legado) + -50 (sobra sem cobertura, a custo 0)
    expect(saidaVirtual.quantidade.toString()).toBe("-100");
    // media ponderada: (50*0.30 + 50*0) / 100 = 0.15 - NAO "0" (o bug do
    // achado Minor, que descartava o custo legado da fatia coberta)
    expect(saidaVirtual.custoUnitario.toFixed(2)).toBe("0.15");
  });
});

/**
 * Regressão dos Críticos 1 e 2 (revisão de branch): reproduz, de forma
 * DETERMINÍSTICA, a ordem de trava PRÉ-FIX que deadlockava contra uma
 * venda real. Determinismo vem de um rendezvous em JS puro — cada lado
 * sinaliza (resolve uma Promise) assim que o `await` da sua PRIMEIRA
 * trava retorna (ou seja, só depois que o Postgres já concedeu aquela
 * trava de verdade) e só then avança para pedir o recurso que o outro
 * lado está segurando. Isso NÃO é uma corrida por sorte de agendamento:
 * as duas transações ficam garantidamente esperando uma pela outra antes
 * do Postgres rodar o detector de deadlock.
 *
 * Os dois testes abaixo reconstroem, em SQL cru, a query exata que
 * `registrarAjuste`/`custoDaProducao` usavam ANTES do fix (documentada no
 * relatório da revisão e nas docstrings deste módulo) — não chamam os
 * controllers, porque a versão pré-fix não existe mais no código para
 * chamar. Rodei os dois contra o Postgres real: ambos reproduzem 40P01
 * ("deadlock detected") de forma 100% determinística nesta máquina, o que
 * confirma que teriam pego os dois Críticos antes do fix. Servem como
 * canário permanente do CONTRATO de aplicarMovimentos.ts: se algum código
 * voltar a travar "Stock" antes dos lotes, ou a travar só
 * `quantidade > 0` pulando o virtual, estes testes voltam a deadlockar.
 *
 * A prova de que o FIX resolve isso (não só que o bug existia) está em
 * movimentoController.test.ts, describe "concorrência real (regressão dos
 * Críticos 1 e 2)": chama os controllers de verdade, concorrentes com uma
 * venda de verdade, sem rendezvous forçado (não há mais ordem adversarial
 * possível pós-fix - ver comentário lá).
 */
describe("regressão: ordem de trava pré-fix deadlockava contra uma venda (Críticos 1 e 2)", () => {
  beforeEach(async () => { await limparEstoque(); });

  async function cenario() {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque-deadlock" }, update: {},
      create: { slug: "test-estoque-deadlock", nome: "T", main_color: "#000", OnClose: false },
    });
    const queijo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });
    return { tenantId: tenant.id, queijoId: queijo.id };
  }

  function esperaUmaRejeicaoComDeadlock(results: PromiseSettledResult<unknown>[]) {
    const rejeitadas = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected"
    );
    const cumpridas = results.filter((r) => r.status === "fulfilled");
    // Se as duas transações completassem sem se cruzar (rendezvous não
    // travando de verdade), as duas seriam "fulfilled" e este assert
    // pegaria isso - a prova de que elas REALMENTE se cruzaram está no
    // código de erro abaixo, não só na contagem.
    expect(rejeitadas).toHaveLength(1);
    expect(cumpridas).toHaveLength(1);
    const erro = rejeitadas[0].reason as { code?: string; meta?: { code?: string } };
    expect(erro.code).toBe("P2010"); // Prisma: erro cru do Postgres numa $queryRaw
    expect(erro.meta?.code).toBe("40P01"); // Postgres: "deadlock_detected"
  }

  it("CRÍTICO 1 (canário): Stock-antes-dos-lotes deadlocka contra aplicarMovimentos", async () => {
    const { tenantId, queijoId } = await cenario();
    await prismaTest.stockLote.create({
      data: {
        tenantId, insumoId: queijoId, quantidadeInicial: D(1000),
        quantidade: D(1000), custoUnitario: D("0.05"), semOrigem: false,
      },
    });
    await prismaTest.stock.create({ data: { tenantId, insumoId: queijoId, quantidade: D(1000) } });

    let ajusteSeguraStock: () => void;
    const ajusteSeguraStockP = new Promise<void>((r) => { ajusteSeguraStock = r; });
    let vendaSeguraLotes: () => void;
    const vendaSeguraLotesP = new Promise<void>((r) => { vendaSeguraLotes = r; });

    // T1: reproduz literalmente a ordem PRÉ-FIX de registrarAjuste -
    // "Stock" primeiro, "StockLote" depois.
    const ajusteAntigo = prismaTest.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT quantidade FROM "Stock" WHERE "insumoId" = ${queijoId} FOR UPDATE
      `;
      ajusteSeguraStock();
      await vendaSeguraLotesP;
      await tx.$queryRaw`
        SELECT id FROM "StockLote"
        WHERE "insumoId" = ${queijoId} AND quantidade > 0
        FOR UPDATE
      `;
    }, { timeout: 15000 });

    // T2: uma venda de verdade, via aplicarMovimentos (já correto antes e
    // depois do fix - o bug era só do lado do ajuste).
    const venda = prismaTest.$transaction(async (tx) => {
      await travarLotesDoInsumo(tx, queijoId, tenantId);
      vendaSeguraLotes();
      await ajusteSeguraStockP;
      await aplicarMovimentos(
        tx, [{ insumoId: queijoId, quantidade: D(-100), tipo: "SAIDA_VENDA" }], { tenantId }
      );
    }, { timeout: 15000 });

    const results = await Promise.allSettled([ajusteAntigo, venda]);
    esperaUmaRejeicaoComDeadlock(results);
  }, 20000);

  it("CRÍTICO 2 (canário): travar só quantidade>0 (pula o virtual) deadlocka contra aplicarMovimentos", async () => {
    const { tenantId, queijoId } = await cenario();
    await prismaTest.stockLote.create({
      data: {
        tenantId, insumoId: queijoId, quantidadeInicial: D(1000),
        quantidade: D(1000), custoUnitario: D("0.05"), semOrigem: false,
      },
    });
    await prismaTest.stock.create({ data: { tenantId, insumoId: queijoId, quantidade: D(1000) } });

    let producaoSeguraLoteReal: () => void;
    const producaoSeguraLoteRealP = new Promise<void>((r) => { producaoSeguraLoteReal = r; });
    let vendaSeguraVirtual: () => void;
    const vendaSeguraVirtualP = new Promise<void>((r) => { vendaSeguraVirtual = r; });

    // T1: reproduz literalmente a ordem PRÉ-FIX de custoDaProducao - só o
    // lote de quantidade > 0, o virtual (quantidade 0) nunca é tocado por
    // esta query.
    const producaoAntiga = prismaTest.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT quantidade, "custoUnitario" FROM "StockLote"
        WHERE "insumoId" = ${queijoId} AND quantidade > 0
        FOR UPDATE
      `;
      producaoSeguraLoteReal();
      await vendaSeguraVirtualP;
      // registrarProducao, na sequência, chama aplicarMovimentos - cujo
      // primeiro ato neste insumo é travar o virtual.
      await travarLotesDoInsumo(tx, queijoId, tenantId);
    }, { timeout: 15000 });

    // T2: uma venda de verdade. Reproduz aqui só o PRIMEIRO passo dela
    // (garantirLoteVirtual, verbatim) para poder inserir o rendezvous
    // entre travar o virtual e travar os lotes reais - travarLotesDoInsumo
    // não expõe esse ponto intermediário como seam de teste. O restante
    // (consumo FEFO) chama aplicarMovimentos de verdade.
    const venda = prismaTest.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial",
                                 quantidade,"custoUnitario",validade,"semOrigem",
                                 created_at, updated_at)
        VALUES (${tenantId}, ${queijoId}, 0, 0, 0, NULL, true, NOW(), NOW())
        ON CONFLICT ("insumoId") WHERE "semOrigem" = true DO NOTHING
      `;
      await tx.$queryRaw`
        SELECT id FROM "StockLote"
        WHERE "insumoId" = ${queijoId} AND "semOrigem" = true
        FOR UPDATE
      `;
      vendaSeguraVirtual();
      await producaoSeguraLoteRealP;
      await aplicarMovimentos(
        tx, [{ insumoId: queijoId, quantidade: D(-100), tipo: "SAIDA_VENDA" }], { tenantId }
      );
    }, { timeout: 15000 });

    const results = await Promise.allSettled([producaoAntiga, venda]);
    esperaUmaRejeicaoComDeadlock(results);
  }, 20000);
});

/**
 * Regressão do Important 1 (achado do review): stock_movement_pedido_unico
 * (migration 20260827130000_estoque_movimento_pedido_unico_null_seguro) é
 * NULLS NOT DISTINCT — duas linhas com "orderId" NULL colidiriam entre si
 * SE o índice não tivesse `WHERE "orderId" IS NOT NULL`. Movimentos
 * manuais (entrada avulsa, perda, ajuste, produção) nunca têm orderId — é
 * exatamente esse predicado que os isenta da checagem de unicidade.
 *
 * Prova, não suposição: rodei este MESMO teste contra o banco de teste com
 * o índice recriado SEM o `WHERE "orderId" IS NOT NULL` (só
 * `NULLS NOT DISTINCT`) — a segunda PERDA falhou com
 * PrismaClientKnownRequestError "Unique constraint failed on the fields:
 * (orderId,insumoId,tipo,loteId)" (P2002) dentro de gravarMovimento. Com
 * o WHERE presente (o que está commitado, e o que este teste roda), as
 * duas PERDA passam. Isso é o que este teste garante permanentemente: se
 * alguém "simplificar" a migration removendo o WHERE, este teste passa a
 * falhar.
 */
describe("stock_movement_pedido_unico não bloqueia movimentos manuais repetidos", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("duas PERDA do mesmo insumo, sem orderId, aplicam as duas (sem P2002)", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: insumo.id, quantidade: D(1000), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.05"),
      }], { tenantId: tenant.id }));

    // Duas PERDA "iguais": mesmo insumoId, mesmo tipo, sem orderId (nunca
    // ligadas a pedido). orderId NULL nas duas — é justamente o caso que
    // NULLS NOT DISTINCT trataria como duplicata se não fosse pelo WHERE.
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: insumo.id, quantidade: D(-10), tipo: "PERDA",
      }], { tenantId: tenant.id, motivo: "quebra 1" }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: insumo.id, quantidade: D(-10), tipo: "PERDA",
      }], { tenantId: tenant.id, motivo: "quebra 2" }));

    const perdas = await prismaTest.stockMovement.count({
      where: { insumoId: insumo.id, tipo: "PERDA" },
    });
    expect(perdas).toBe(2);
    const stock = await prismaTest.stock.findUniqueOrThrow({
      where: { insumoId: insumo.id },
    });
    expect(stock.quantidade.toString()).toBe("980");
  });
});

/**
 * As duas adicoes que a compra registrada em nota exigiu do razao: dizer
 * QUANDO o fato aconteceu e devolver QUAL lote nasceu de cada linha.
 */
describe("data do fato e lote devolvido", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("devolve o lote criado por cada entrada, na ordem da ENTRADA", async () => {
    const { tenantId, queijoId } = await cenario();
    const bacon = await prismaTest.insumo.create({
      data: { tenantId, nome: "Bacon", unidadeBase: "g" },
    });

    // De proposito fora da ordem de insumoId: a funcao reordena por insumo
    // para travar sempre na mesma sequencia, e o resultado precisa voltar
    // na ordem em que o chamador escreveu.
    const linhas = [
      { insumoId: bacon.id, quantidade: D(2000), tipo: "ENTRADA_COMPRA" as const, custoUnitario: D("0.03") },
      { insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA" as const, custoUnitario: D("0.05") },
    ];
    const resultado = await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, linhas, { tenantId }));

    expect(resultado).toHaveLength(2);
    expect(resultado[0].entrada).toBe(linhas[0]);
    expect(resultado[1].entrada).toBe(linhas[1]);

    const doBacon = await prismaTest.stockLote.findUniqueOrThrow({
      where: { id: resultado[0].loteId! },
    });
    expect(doBacon.insumoId).toBe(bacon.id);
    const doQueijo = await prismaTest.stockLote.findUniqueOrThrow({
      where: { id: resultado[1].loteId! },
    });
    expect(doQueijo.insumoId).toBe(queijoId);
  });

  it("duas linhas do MESMO insumo viram dois lotes distintos", async () => {
    const { tenantId, queijoId } = await cenario();
    const linhas = [
      { insumoId: queijoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA" as const, custoUnitario: D("0.04") },
      { insumoId: queijoId, quantidade: D(500), tipo: "ENTRADA_COMPRA" as const, custoUnitario: D("0.06") },
    ];
    const resultado = await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, linhas, { tenantId }));

    expect(resultado[0].loteId).not.toBe(resultado[1].loteId);
    expect(await saldoInsumo(queijoId)).toBe("1500");
  });

  it("saida nao cria lote: devolve null", async () => {
    const { tenantId, queijoId } = await cenario();
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(1000),
        tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      }], { tenantId }));

    const saida = [{ insumoId: queijoId, quantidade: D(-100), tipo: "PERDA" as const }];
    const resultado = await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, saida, { tenantId, motivo: "quebra" }));
    expect(resultado[0].loteId).toBeNull();
  });

  it("`quando` carimba o movimento no dia do FATO, nao no do registro", async () => {
    const { tenantId, queijoId } = await cenario();
    const sabado = new Date("2026-11-14T12:00:00.000Z");

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(1000),
        tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"), quando: sabado,
      }], { tenantId }));

    const mov = await prismaTest.stockMovement.findFirstOrThrow({
      where: { insumoId: queijoId, tipo: "ENTRADA_COMPRA" },
    });
    expect(mov.created_at.toISOString()).toBe(sabado.toISOString());
    // O lote nasce no mesmo dia: um lote de hoje com movimento de sabado
    // seriam duas versoes do mesmo fato.
    const lote = await prismaTest.stockLote.findUniqueOrThrow({
      where: { id: mov.loteId! },
    });
    expect(lote.created_at.toISOString()).toBe(sabado.toISOString());
  });

  it("sem `quando`, o carimbo continua sendo agora", async () => {
    const { tenantId, queijoId } = await cenario();
    const antes = new Date();
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(1000),
        tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      }], { tenantId }));

    const mov = await prismaTest.stockMovement.findFirstOrThrow({
      where: { insumoId: queijoId, tipo: "ENTRADA_COMPRA" },
    });
    expect(mov.created_at.getTime()).toBeGreaterThanOrEqual(antes.getTime() - 1000);
  });

  it("a data no passado NAO reescreve o saldo: `saldoApos` e o do instante", async () => {
    const { tenantId, queijoId } = await cenario();
    // Primeiro uma entrada de hoje, depois uma datada de ontem.
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(1000),
        tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      }], { tenantId }));
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{
        insumoId: queijoId, quantidade: D(500), tipo: "ENTRADA_COMPRA",
        custoUnitario: D("0.06"), quando: new Date("2026-11-14T12:00:00.000Z"),
      }], { tenantId }));

    const movimentos = await prismaTest.stockMovement.findMany({
      where: { insumoId: queijoId }, orderBy: { id: "asc" },
    });
    // A ordem do razao e a de insercao (id), nao a das datas.
    expect(movimentos.map((m) => m.saldoApos.toString())).toEqual(["1000", "1500"]);
    expect(await saldoInsumo(queijoId)).toBe("1500");
  });
});
