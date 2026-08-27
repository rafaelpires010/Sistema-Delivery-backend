import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
import {
  calcularAjuste,
  quantidadeDaEntrada,
  registrarEntrada,
  registrarPerda,
  registrarAjuste,
  registrarProducao,
  listarMovimentos,
} from "./movimentoController";

const D = (n: string | number) => new Prisma.Decimal(n);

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
  return res;
}

async function montarTenant(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

async function montarInsumo(tenantId: number, nome: string) {
  return prismaTest.insumo.create({
    data: { tenantId, nome, unidadeBase: "g" },
  });
}

/**
 * Dá saldo a um insumo criando o LOTE real (fonte de verdade, desde a
 * do schema de lote) e o agregado `Stock` correspondente — os dois precisam existir
 * de forma consistente porque `registrarAjuste` ainda lê `Stock.quantidade`
 * sob FOR UPDATE, enquanto o custo vigente e o FEFO vêm de `StockLote`.
 */
async function darSaldo(
  tenantId: number,
  insumoId: number,
  quantidade: Prisma.Decimal,
  custoUnitario: Prisma.Decimal
) {
  await prismaTest.stockLote.create({
    data: {
      tenantId,
      insumoId,
      quantidadeInicial: quantidade,
      quantidade,
      custoUnitario,
      semOrigem: false,
    },
  });
  await prismaTest.stock.create({
    data: { tenantId, insumoId, quantidade },
  });
}

describe("quantidadeDaEntrada", () => {
  it("multiplica embalagens pelo fator de conversão", () => {
    // 2 caixas de 10.000 g
    expect(quantidadeDaEntrada(D(2), D(10000)).toString()).toBe("20000");
  });

  it("fator 1 significa que já veio na unidade base", () => {
    expect(quantidadeDaEntrada(D(500), D(1)).toString()).toBe("500");
  });
});

describe("calcularAjuste", () => {
  it("contagem MENOR que o sistema gera diferença negativa", () => {
    // sistema diz 1000, contamos 850 => -150
    expect(calcularAjuste(D(1000), D(850)).toString()).toBe("-150");
  });

  it("contagem MAIOR que o sistema gera diferença positiva", () => {
    expect(calcularAjuste(D(1000), D(1200)).toString()).toBe("200");
  });

  it("contagem igual gera zero", () => {
    expect(calcularAjuste(D(1000), D(1000)).toString()).toBe("0");
  });

  it("ajusta a partir de saldo negativo", () => {
    // sistema diz -100, contamos 50 => +150
    expect(calcularAjuste(D(-100), D(50)).toString()).toBe("150");
  });
});

describe("movimentoController (integração)", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  describe("registrarEntrada", () => {
    it("converte embalagem para unidade base e calcula custoUnitario a partir do custoTotal", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: {
          insumoId: queijo.id,
          quantidade: "2",
          fatorConversao: "10000",
          custoTotal: "420.00",
        },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.quantidade).toBe("20000");
      expect(res.body.custoUnitario).toBe("0.021");

      const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijo.id } });
      expect(saldo!.quantidade.toString()).toBe("20000");

      const lote = await prismaTest.stockLote.findFirstOrThrow({
        where: { insumoId: queijo.id, semOrigem: false },
      });
      expect(lote.quantidade.toString()).toBe("20000");
      expect(lote.custoUnitario.toFixed(3)).toBe("0.021");

      const mov = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: queijo.id },
      });
      expect(mov.tipo).toBe("ENTRADA_COMPRA");
      expect(mov.quantidade.toString()).toBe("20000");
    });

    it("fatorConversao ausente assume 1 (já veio na unidade base)", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidade: "500", custoTotal: "25" },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.quantidade).toBe("500");
    });

    it("recusa quando o tenant não existe, com 404", async () => {
      const req: any = {
        params: { tenantSlug: "tenant-inexistente" },
        body: { insumoId: 1, quantidade: "1", custoTotal: "1" },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toBe("Tenant não encontrado.");
    });

    it("recusa quando o insumo não existe (ou é de outro tenant), com 404", async () => {
      const t1 = await montarTenant("test-mov-t1");
      const t2 = await montarTenant("test-mov-t2");
      const insumoDeOutroTenant = await montarInsumo(t2.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug },
        body: { insumoId: insumoDeOutroTenant.id, quantidade: "1", custoTotal: "1" },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toBe("Insumo não encontrado.");
    });

    it("recusa quantidade <= 0, com 400", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidade: "0", custoTotal: "1" },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("quantidade deve ser maior que zero.");
    });

    it("recusa custoTotal ausente ou malformado, com 400", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidade: "1", custoTotal: "abacate" },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("custoTotal inválido.");
    });

    it("entrada com validade cria lote com a data", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: {
          insumoId: queijo.id,
          quantidade: "2",
          fatorConversao: "10000",
          custoTotal: "420.00",
          validade: "2026-09-15",
        },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      expect(res.statusCode).toBe(201);
      const lote = await prismaTest.stockLote.findFirstOrThrow({
        where: { insumoId: queijo.id, semOrigem: false },
      });
      expect(lote.quantidade.toString()).toBe("20000");
      expect(lote.custoUnitario.toFixed(3)).toBe("0.021");
      expect(lote.validade?.toISOString().slice(0, 10)).toBe("2026-09-15");
    });

    it("entrada com validade invalida devolve 400, nao 500", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: {
          insumoId: queijo.id,
          quantidade: "1",
          fatorConversao: "1",
          custoTotal: "10.00",
          validade: "isto-nao-e-data",
        },
      };
      const res = mockRes();
      await registrarEntrada(req, res);

      // Data malformada é erro do cliente. Deixar o Date inválido chegar no
      // Prisma produziria 500 e mensagem inútil.
      expect(res.statusCode).toBe(400);
      expect(await prismaTest.stockLote.count({ where: { insumoId: queijo.id } })).toBe(0);
    });
  });

  describe("registrarPerda", () => {
    it("exige motivo, com 400", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidade: "10" },
      };
      const res = mockRes();
      await registrarPerda(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Motivo é obrigatório em perda.");
    });

    it("recusa motivo em branco, com 400", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidade: "10", motivo: "   " },
      };
      const res = mockRes();
      await registrarPerda(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Motivo é obrigatório em perda.");
    });

    it("grava quantidade NEGATIVA e reduz o saldo, guardando o motivo", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      await darSaldo(t.id, queijo.id, D(1000), D("0.05"));

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidade: "150", motivo: "Queda no chão" },
      };
      const res = mockRes();
      await registrarPerda(req, res);

      expect(res.statusCode).toBe(201);

      const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijo.id } });
      expect(saldo!.quantidade.toString()).toBe("850");

      const mov = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: queijo.id, tipo: "PERDA" },
      });
      expect(mov.quantidade.toString()).toBe("-150");
      expect(mov.motivo).toBe("Queda no chão");
    });

    it("recusa quando o insumo não existe, com 404", async () => {
      const t = await montarTenant("test-mov-t1");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: 999999, quantidade: "10", motivo: "sumiu" },
      };
      const res = mockRes();
      await registrarPerda(req, res);

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toBe("Insumo não encontrado.");
    });

    it("perda consome o lote que vence primeiro", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      // lote que vence DEPOIS, criado primeiro
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(
          tx,
          [
            {
              insumoId: queijo.id,
              quantidade: D(300),
              tipo: "ENTRADA_COMPRA",
              custoUnitario: D("0.10"),
              validade: new Date("2026-12-01"),
            },
          ],
          { tenantId: t.id }
        )
      );
      // lote que vence ANTES
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(
          tx,
          [
            {
              insumoId: queijo.id,
              quantidade: D(200),
              tipo: "ENTRADA_COMPRA",
              custoUnitario: D("0.20"),
              validade: new Date("2026-09-01"),
            },
          ],
          { tenantId: t.id }
        )
      );

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidade: "50", motivo: "queimou" },
      };
      const res = mockRes();
      await registrarPerda(req, res);

      expect(res.statusCode).toBe(201);
      const perda = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: queijo.id, tipo: "PERDA" },
      });
      const loteQueVenceAntes = await prismaTest.stockLote.findFirstOrThrow({
        where: { insumoId: queijo.id, validade: new Date("2026-09-01") },
      });
      // o que estraga é o mais velho: a perda sai do lote que vence antes
      expect(perda.loteId).toBe(loteQueVenceAntes.id);
      expect(loteQueVenceAntes.quantidade.toString()).toBe("150");
    });
  });

  describe("registrarAjuste", () => {
    it("exige motivo, com 400", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "850" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Motivo é obrigatório em ajuste.");
    });

    it("grava a DIFERENÇA, não o total contado (sistema=1000, contagem=850 => -150)", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      await darSaldo(t.id, queijo.id, D(1000), D("0.05"));

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "850", motivo: "Contagem mensal" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.diferenca).toBe("-150");

      const mov = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: queijo.id, tipo: "AJUSTE_INVENTARIO" },
      });
      // A regra crítica: o razão guarda -150, NUNCA 850.
      expect(mov.quantidade.toString()).toBe("-150");

      const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijo.id } });
      expect(saldo!.quantidade.toString()).toBe("850");
    });

    it("contagem MAIOR que o sistema grava diferença positiva e exige custoUnitario válido", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      await darSaldo(t.id, queijo.id, D(1000), D("0.05"));

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "1200", motivo: "Sobra encontrada" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.diferenca).toBe("200");

      const mov = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: queijo.id, tipo: "AJUSTE_INVENTARIO" },
      });
      expect(mov.quantidade.toString()).toBe("200");
      expect(mov.custoUnitario.toString()).toBe("0.05");
    });

    it("quando a contagem bate com o sistema, não grava movimento nenhum", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      await darSaldo(t.id, queijo.id, D(1000), D("0.05"));

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "1000", motivo: "Contagem mensal" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.diferenca).toBe("0");

      const total = await prismaTest.stockMovement.count({ where: { insumoId: queijo.id } });
      expect(total).toBe(0);
    });

    it("insumo sem saldo prévio é tratado como saldo zero", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      // nenhum Stock/StockLote criado

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "300", motivo: "Primeira contagem" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.diferenca).toBe("300");
    });

    it("ajuste positivo vai ao lote virtual", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "500", motivo: "contagem mensal" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(201);
      const virtual = await prismaTest.stockLote.findFirstOrThrow({
        where: { insumoId: queijo.id, semOrigem: true },
      });
      // ajuste positivo cria estoque sem procedência nem validade conhecida
      expect(virtual.quantidade.toString()).toBe("500");
      expect(virtual.validade).toBeNull();
    });

    it("Important: custo do ajuste positivo ignora o lote virtual (nao pondera com custo sem procedencia)", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      await darSaldo(t.id, queijo.id, D(1000), D("0.10"));

      // Ajuste positivo anterior ativa o lote virtual com 1000g a custo 0
      // (sem procedencia - nao e uma compra real, so uma contagem a mais).
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: queijo.id, quantidade: D(1000), tipo: "AJUSTE_INVENTARIO", custoUnitario: D(0),
        }], { tenantId: t.id, motivo: "contagem anterior" }));

      // saldo agora: 1000 (real, 0.10) + 1000 (virtual, 0) = 2000. Nova
      // contagem 2500 => diferenca +500, positiva, precisa de custoUnitario.
      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "2500", motivo: "segunda contagem" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.diferenca).toBe("500");

      const mov = await prismaTest.stockMovement.findFirst({
        where: { insumoId: queijo.id, tipo: "AJUSTE_INVENTARIO" },
        orderBy: { id: "desc" },
      });
      // custo = media do lote REAL sozinho (0.10). Pre-fix, o virtual
      // (1000g @ 0) entrava na media junto e derrubava para
      // (1000*0.10 + 1000*0) / 2000 = 0.05 - metade do valor correto.
      expect(mov!.custoUnitario.toFixed(2)).toBe("0.10");
    });
  });

  describe("registrarProducao", () => {
    async function cenarioProducao() {
      const t = await montarTenant("test-mov-t1");
      const paoPronto = await montarInsumo(t.id, "Pão pronto");
      const farinha = await montarInsumo(t.id, "Farinha");
      const fermento = await montarInsumo(t.id, "Fermento");

      // Estoque inicial dos insumos consumidos, com custo médio conhecido
      // (agora vindo de um lote real, não mais de Stock.custoMedio).
      await darSaldo(t.id, farinha.id, D(10000), D("0.01"));
      await darSaldo(t.id, fermento.id, D(1000), D("0.10"));

      // Ficha do Pão pronto: rende 10 unidades, consumindo 1000g de farinha
      // e 50g de fermento por execução.
      const ficha = await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id,
          insumoId: paoPronto.id,
          rendimento: D(10),
          itens: {
            create: [
              { insumoId: farinha.id, quantidade: D(1000) },
              { insumoId: fermento.id, quantidade: D(50) },
            ],
          },
        },
      });

      return { tenant: t, paoPronto, farinha, fermento, ficha };
    }

    it("gera PRODUCAO_CONSUMO negativo em cada insumo da ficha e PRODUCAO_ENTRADA positivo no produzido, na mesma transação", async () => {
      const { tenant, paoPronto, farinha, fermento } = await cenarioProducao();

      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { insumoId: paoPronto.id, execucoes: "1" },
      };
      const res = mockRes();
      await registrarProducao(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.produzido).toBe("10");

      const consumoFarinha = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: farinha.id, tipo: "PRODUCAO_CONSUMO" },
      });
      expect(consumoFarinha.quantidade.toString()).toBe("-1000");

      const consumoFermento = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: fermento.id, tipo: "PRODUCAO_CONSUMO" },
      });
      expect(consumoFermento.quantidade.toString()).toBe("-50");

      const entradaPao = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: paoPronto.id, tipo: "PRODUCAO_ENTRADA" },
      });
      expect(entradaPao.quantidade.toString()).toBe("10");

      const saldoPao = await prismaTest.stock.findUnique({ where: { insumoId: paoPronto.id } });
      expect(saldoPao!.quantidade.toString()).toBe("10");
    });

    it("custoUnitario do produzido é o custo dos insumos consumidos dividido pelo rendimento total", async () => {
      const { tenant, paoPronto } = await cenarioProducao();

      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { insumoId: paoPronto.id, execucoes: "1" },
      };
      const res = mockRes();
      await registrarProducao(req, res);

      // custo = (1000g * 0.01 + 50g * 0.10) / 10 = (10 + 5) / 10 = 1.5
      expect(res.body.custoUnitario).toBe("1.5");

      const lotePao = await prismaTest.stockLote.findFirstOrThrow({
        where: { insumoId: paoPronto.id, semOrigem: false },
      });
      expect(lotePao.custoUnitario.toString()).toBe("1.5");
    });

    it("execucoes multiplica consumo e produção proporcionalmente", async () => {
      const { tenant, paoPronto, farinha } = await cenarioProducao();

      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { insumoId: paoPronto.id, execucoes: "3" },
      };
      const res = mockRes();
      await registrarProducao(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.produzido).toBe("30");

      const consumoFarinha = await prismaTest.stockMovement.findFirstOrThrow({
        where: { insumoId: farinha.id, tipo: "PRODUCAO_CONSUMO" },
      });
      expect(consumoFarinha.quantidade.toString()).toBe("-3000");
    });

    it("recusa quando o insumo não tem ficha de produção cadastrada, com 400", async () => {
      const t = await montarTenant("test-mov-t1");
      const semFicha = await montarInsumo(t.id, "Sem ficha");

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: semFicha.id, execucoes: "1" },
      };
      const res = mockRes();
      await registrarProducao(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Insumo não tem ficha de produção cadastrada.");

      const total = await prismaTest.stockMovement.count();
      expect(total).toBe(0);
    });

    it("recusa execucoes <= 0, com 400", async () => {
      const { tenant, paoPronto } = await cenarioProducao();

      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { insumoId: paoPronto.id, execucoes: "0" },
      };
      const res = mockRes();
      await registrarProducao(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("execucoes deve ser maior que zero.");
    });

    it("falha no meio da transação não deixa nenhuma perna persistida (nem consumo, nem entrada)", async () => {
      const t = await montarTenant("test-mov-t1");
      // Criados nesta ordem para que farinhaBoa tenha o menor insumoId e
      // fermentoRuim o segundo menor: aplicarMovimentos processa em ordem
      // ascendente de insumoId, então farinhaBoa é aplicada (sem erro,
      // ainda não commitada) ANTES de fermentoRuim estourar a coluna
      // Decimal(18,6) do razão (12 dígitos inteiros no máximo).
      //
      // O consumo FEFO grava por LOTE, não a demanda total de uma
      // vez: o que precisa estourar é a SOBRA que vai para o lote virtual
      // depois de esgotar o lote real (1.000.000), não a demanda bruta.
      const farinhaBoa = await montarInsumo(t.id, "Farinha boa");
      const fermentoRuim = await montarInsumo(t.id, "Fermento estourado");
      const paoPronto = await montarInsumo(t.id, "Pão pronto");

      await darSaldo(t.id, farinhaBoa.id, D(1000000), D("0.01"));
      await darSaldo(t.id, fermentoRuim.id, D(1000000), D("0.10"));

      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id,
          insumoId: paoPronto.id,
          rendimento: D(1),
          itens: {
            create: [
              // farinhaBoa: demanda = 1 * 1e8 = 1e8; sobra sobre o lote real
              // (1.000.000) = 99.000.000 — 8 dígitos, cabe folgado.
              { insumoId: farinhaBoa.id, quantidade: D("1") },
              // fermentoRuim: demanda = 20000 * 1e8 = 2e12; sobra sobre o
              // lote real (1.000.000) = 1.999.999.000.000 — 13 dígitos:
              // estoura o Decimal(18,6) do razão (máx. 12 dígitos inteiros)
              // de forma determinística, um erro genuíno do Postgres, não
              // um mock.
              { insumoId: fermentoRuim.id, quantidade: D("20000") },
            ],
          },
        },
      });

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: paoPronto.id, execucoes: "100000000" },
      };
      const res = mockRes();
      await registrarProducao(req, res);

      expect(res.statusCode).toBe(500);
      expect(res.body.error).toBe("Erro ao registrar produção interna.");

      // Nem a perna da farinha (processada antes do estouro, mas na mesma
      // transação), nem a do fermento, nem a entrada do pão sobreviveram:
      // rollback é tudo-ou-nada.
      expect(await prismaTest.stockMovement.count()).toBe(0);

      const saldoFarinha = await prismaTest.stock.findUnique({ where: { insumoId: farinhaBoa.id } });
      expect(saldoFarinha!.quantidade.toString()).toBe("1000000");

      const saldoFermento = await prismaTest.stock.findUnique({ where: { insumoId: fermentoRuim.id } });
      expect(saldoFermento!.quantidade.toString()).toBe("1000000");

      const saldoPao = await prismaTest.stock.findUnique({ where: { insumoId: paoPronto.id } });
      expect(saldoPao).toBeNull();
    });

    it("Important: custo da producao ignora o lote virtual do insumo consumido", async () => {
      const t = await montarTenant("test-mov-t1");
      const farinha = await montarInsumo(t.id, "Farinha");
      const paoPronto = await montarInsumo(t.id, "Pão pronto");
      await darSaldo(t.id, farinha.id, D(1000), D("0.10"));

      // Ajuste positivo anterior ativa o lote virtual da farinha com
      // 1000g a custo 0 (sem procedencia).
      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: farinha.id, quantidade: D(1000), tipo: "AJUSTE_INVENTARIO", custoUnitario: D(0),
        }], { tenantId: t.id, motivo: "contagem" }));

      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id, insumoId: paoPronto.id, rendimento: D(1),
          itens: { create: [{ insumoId: farinha.id, quantidade: D(1000) }] },
        },
      });

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: paoPronto.id, execucoes: "1" },
      };
      const res = mockRes();
      await registrarProducao(req, res);

      expect(res.statusCode).toBe(201);
      // custo = (1000 * 0.10) / 1 = 100. Pre-fix, a media incluia o
      // virtual (1000 @ 0): (1000*0.10 + 1000*0) / 2000 = 0.05 -> custo
      // gravado no lote produzido seria 50, metade do correto - e esse
      // erro fica gravado pra sempre, o razao é append-only.
      expect(res.body.custoUnitario).toBe("100");

      const lotePao = await prismaTest.stockLote.findFirstOrThrow({
        where: { insumoId: paoPronto.id, semOrigem: false },
      });
      expect(lotePao.custoUnitario.toString()).toBe("100");
    });
  });

  /**
   * Regressão dos Críticos 1 e 2: chama os CONTROLLERS de verdade
   * (`registrarAjuste`, `registrarProducao`) concorrentes com uma venda de
   * verdade (`aplicarMovimentos`, o mesmo caminho que orderController.ts
   * usa), disparados via Promise.all - nunca um `await` sequencial entre
   * os dois, então as duas transações realmente correm ao mesmo tempo.
   *
   * SEM rendezvous forçado aqui, diferente dos testes-canário em
   * aplicarMovimentos.test.ts, e por um motivo estrutural: pós-fix, os
   * dois lados (ajuste/produção via travarLotesDoInsumo, e a venda via
   * aplicarMovimentos) pedem o MESMO primeiro recurso na MESMA ordem — o
   * lote virtual do insumo, depois todos os lotes reais em ordem de id.
   * Isso é uma ordem total de aquisição de trava entre os dois lados: não
   * existe interleaving possível (não importa quem chegue primeiro) que
   * feche um ciclo, então não há adversário para forçar via rendezvous -
   * só serialização, nunca deadlock. Um rendezvous faria as duas
   * transações eternamente esperando a sinalização uma da outra sem
   * nenhuma travar de verdade primeiro (o segundo lado bloqueia DENTRO da
   * chamada, antes de sinalizar nada) - travaria o teste, não o Postgres.
   * Ver a docstring de travarLotesDoInsumo/aplicarMovimentos.ts para a
   * garantia formal.
   *
   * Essa garantia estrutural é o que torna estes testes um bom sinal
   * mesmo sem rendezvous - mas a prova DETERMINÍSTICA de que a versão
   * pré-fix realmente deadlockava está nos testes-canário de
   * aplicarMovimentos.test.ts (describe "regressão: ordem de trava
   * pré-fix..."), que reproduzem a query exata de antes do fix com um
   * rendezvous em JS e batem em 40P01 de forma 100% repetível.
   */
  describe("concorrência real: ajuste/produção vs. venda no mesmo insumo (regressão dos Críticos 1 e 2)", () => {
    it("ajuste concorrente com uma venda no mesmo insumo nao deadlocka", async () => {
      const t = await montarTenant("test-mov-concorrencia");
      const queijo = await montarInsumo(t.id, "Queijo");
      await darSaldo(t.id, queijo.id, D(1000), D("0.05"));

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "1200", motivo: "contagem concorrente" },
      };
      const res = mockRes();

      const ajuste = registrarAjuste(req, res);
      const venda = prismaTest.$transaction(
        (tx) => aplicarMovimentos(
          tx, [{ insumoId: queijo.id, quantidade: D(-100), tipo: "SAIDA_VENDA" }], { tenantId: t.id }
        ),
        { timeout: 15000 }
      );

      await expect(Promise.all([ajuste, venda])).resolves.toBeDefined();
      expect(res.statusCode).toBe(201);

      // Qual das duas transações comita primeiro é não-determinístico (é
      // exatamente o que este teste quer: concorrência de verdade, sem
      // rendezvous). E, ao contrário de dois deltas fixos, ajuste NÃO é
      // comutativo com uma venda concorrente: ele lê o saldo vigente e
      // grava a DIFERENÇA até a contagem alvo (1200) - se a venda
      // commitar primeiro (saldo 900), a diferença sobe para 300 e o
      // resultado final é 1200; se o ajuste vencer a corrida primeiro
      // (saldo 1000), a diferença fica 200 e o resultado final é 1100.
      // As duas são corretas para a ordem que de fato aconteceu; o que
      // importa aqui é que NENHUMA delas seja um deadlock, e que a
      // contagem final sempre bata com uma dessas duas ordens válidas -
      // nunca outro número (o que indicaria lost-update).
      const saldo = await prismaTest.stock.findUnique({ where: { insumoId: queijo.id } });
      expect(["1100", "1200"]).toContain(saldo!.quantidade.toString());

      // Invariante de razão (independente de quem venceu a corrida): o
      // agregado bate com o saldo inicial (dado direto por darSaldo, fora
      // do razão) mais a soma de tudo que o razão registrou.
      const soma = await prismaTest.$queryRawUnsafe<{ total: string }[]>(`
        SELECT COALESCE(SUM(quantidade),0)::text AS total
        FROM "StockMovement" WHERE "insumoId" = ${queijo.id}
      `);
      expect(D(1000).add(new Prisma.Decimal(soma[0].total)).toString()).toBe(
        saldo!.quantidade.toString()
      );
    }, 20000);

    it("produção concorrente com uma venda no mesmo insumo consumido nao deadlocka", async () => {
      const t = await montarTenant("test-mov-concorrencia2");
      const farinha = await montarInsumo(t.id, "Farinha");
      const paoPronto = await montarInsumo(t.id, "Pão pronto");
      await darSaldo(t.id, farinha.id, D(10000), D("0.01"));
      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id, insumoId: paoPronto.id, rendimento: D(10),
          itens: { create: [{ insumoId: farinha.id, quantidade: D(1000) }] },
        },
      });

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: paoPronto.id, execucoes: "1" },
      };
      const res = mockRes();

      const producao = registrarProducao(req, res);
      const venda = prismaTest.$transaction(
        (tx) => aplicarMovimentos(
          tx, [{ insumoId: farinha.id, quantidade: D(-500), tipo: "SAIDA_VENDA" }], { tenantId: t.id }
        ),
        { timeout: 15000 }
      );

      await expect(Promise.all([producao, venda])).resolves.toBeDefined();
      expect(res.statusCode).toBe(201);

      const saldoFarinha = await prismaTest.stock.findUnique({ where: { insumoId: farinha.id } });
      // 10000 - 1000 (producao) - 500 (venda) = 8500
      expect(saldoFarinha!.quantidade.toString()).toBe("8500");
    }, 20000);
  });

  describe("listarMovimentos", () => {
    it("retorna os movimentos do tenant, mais recentes primeiro, com dados do insumo", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      await registrarEntrada(
        {
          params: { tenantSlug: t.slug },
          body: { insumoId: queijo.id, quantidade: "1000", custoTotal: "50" },
        } as any,
        mockRes()
      );
      await registrarPerda(
        {
          params: { tenantSlug: t.slug },
          body: { insumoId: queijo.id, quantidade: "100", motivo: "Vencido" },
        } as any,
        mockRes()
      );

      const req: any = { params: { tenantSlug: t.slug }, query: {} };
      const res = mockRes();
      await listarMovimentos(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveLength(2);
      // mais recente primeiro: a perda foi o segundo movimento gravado.
      expect(res.body[0].tipo).toBe("PERDA");
      expect(res.body[0].quantidade).toBe("-100");
      expect(res.body[0].insumo).toBe("Queijo");
      expect(res.body[0].unidade).toBe("g");
      expect(res.body[1].tipo).toBe("ENTRADA_COMPRA");
    });

    it("filtra por insumoId", async () => {
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");
      const molho = await montarInsumo(t.id, "Molho");

      await registrarEntrada(
        {
          params: { tenantSlug: t.slug },
          body: { insumoId: queijo.id, quantidade: "1000", custoTotal: "50" },
        } as any,
        mockRes()
      );
      await registrarEntrada(
        {
          params: { tenantSlug: t.slug },
          body: { insumoId: molho.id, quantidade: "500", custoTotal: "20" },
        } as any,
        mockRes()
      );

      const req: any = {
        params: { tenantSlug: t.slug },
        query: { insumoId: String(molho.id) },
      };
      const res = mockRes();
      await listarMovimentos(req, res);

      expect(res.body).toHaveLength(1);
      expect(res.body[0].insumoId).toBe(molho.id);
    });

    it("não vaza movimentos de outro tenant", async () => {
      const t1 = await montarTenant("test-mov-t1");
      const t2 = await montarTenant("test-mov-t2");
      const queijoT1 = await montarInsumo(t1.id, "Queijo");
      const queijoT2 = await montarInsumo(t2.id, "Queijo");

      await registrarEntrada(
        {
          params: { tenantSlug: t1.slug },
          body: { insumoId: queijoT1.id, quantidade: "1000", custoTotal: "50" },
        } as any,
        mockRes()
      );
      await registrarEntrada(
        {
          params: { tenantSlug: t2.slug },
          body: { insumoId: queijoT2.id, quantidade: "2000", custoTotal: "80" },
        } as any,
        mockRes()
      );

      const req: any = { params: { tenantSlug: t1.slug }, query: {} };
      const res = mockRes();
      await listarMovimentos(req, res);

      expect(res.body).toHaveLength(1);
      expect(res.body[0].insumoId).toBe(queijoT1.id);
    });

    it("expoe o lote de cada movimento, real e virtual", async () => {
      // Regressao encontrada dirigindo a API de verdade, nao em teste: a
      // resposta omitia loteId, e conferir QUAL lote uma saida consumiu
      // exigia abrir o Postgres na mao — justamente a garantia que esta
      // reescrita existe para dar. Nenhum teste afirmava o campo, por
      // isso a omissao passou por 104 testes verdes.
      const t = await montarTenant("test-mov-t1");
      const queijo = await montarInsumo(t.id, "Queijo");

      await registrarEntrada(
        {
          params: { tenantSlug: t.slug },
          body: {
            insumoId: queijo.id, quantidade: "1000",
            custoTotal: "50", validade: "2026-12-01",
          },
        } as any,
        mockRes()
      );
      // Perda maior que o saldo: o que nao tem lote de origem cai no
      // lote virtual, e a resposta precisa distinguir os dois.
      await registrarPerda(
        {
          params: { tenantSlug: t.slug },
          body: { insumoId: queijo.id, quantidade: "1500", motivo: "Enchente" },
        } as any,
        mockRes()
      );

      const req: any = { params: { tenantSlug: t.slug }, query: {} };
      const res = mockRes();
      await listarMovimentos(req, res);

      const entrada = res.body.find((m: any) => m.tipo === "ENTRADA_COMPRA");
      expect(entrada.loteId).toEqual(expect.any(Number));
      expect(entrada.loteSemOrigem).toBe(false);
      expect(new Date(entrada.loteValidade).toISOString().slice(0, 10))
        .toBe("2026-12-01");

      const perdas = res.body.filter((m: any) => m.tipo === "PERDA");
      const noLoteReal = perdas.find((m: any) => m.loteSemOrigem === false);
      const noVirtual = perdas.find((m: any) => m.loteSemOrigem === true);
      expect(noLoteReal).toBeDefined();
      expect(noVirtual).toBeDefined();
      // O lote real cobriu 1000; os 500 restantes nao tinham origem.
      expect(noLoteReal!.quantidade).toBe("-1000");
      expect(noVirtual!.quantidade).toBe("-500");
      expect(noLoteReal!.loteId).toBe(entrada.loteId);
      expect(noVirtual!.loteId).not.toBe(entrada.loteId);
      expect(noVirtual!.loteValidade).toBeNull();
    });

    it("recusa quando o tenant não existe, com 404", async () => {
      const req: any = { params: { tenantSlug: "tenant-inexistente" }, query: {} };
      const res = mockRes();
      await listarMovimentos(req, res);

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toBe("Tenant não encontrado.");
    });
  });
});
