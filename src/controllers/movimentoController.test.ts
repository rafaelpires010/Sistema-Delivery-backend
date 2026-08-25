import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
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
      expect(saldo!.custoMedio.toString()).toBe("0.021");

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
      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: queijo.id, quantidade: D(1000), custoMedio: D("0.05") },
      });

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
      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: queijo.id, quantidade: D(1000), custoMedio: D("0.05") },
      });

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
      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: queijo.id, quantidade: D(1000), custoMedio: D("0.05") },
      });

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
      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: queijo.id, quantidade: D(1000), custoMedio: D("0.05") },
      });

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
      // nenhum Stock criado

      const req: any = {
        params: { tenantSlug: t.slug },
        body: { insumoId: queijo.id, quantidadeContada: "300", motivo: "Primeira contagem" },
      };
      const res = mockRes();
      await registrarAjuste(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.diferenca).toBe("300");
    });
  });

  describe("registrarProducao", () => {
    async function cenarioProducao() {
      const t = await montarTenant("test-mov-t1");
      const paoPronto = await montarInsumo(t.id, "Pão pronto");
      const farinha = await montarInsumo(t.id, "Farinha");
      const fermento = await montarInsumo(t.id, "Fermento");

      // Estoque inicial dos insumos consumidos, com custo médio conhecido.
      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: farinha.id, quantidade: D(10000), custoMedio: D("0.01") },
      });
      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: fermento.id, quantidade: D(1000), custoMedio: D("0.10") },
      });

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

      const saldoPao = await prismaTest.stock.findUnique({ where: { insumoId: paoPronto.id } });
      expect(saldoPao!.custoMedio.toString()).toBe("1.5");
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
      const farinhaBoa = await montarInsumo(t.id, "Farinha boa");
      const fermentoRuim = await montarInsumo(t.id, "Fermento estourado");
      const paoPronto = await montarInsumo(t.id, "Pão pronto");

      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: farinhaBoa.id, quantidade: D(1000000), custoMedio: D("0.01") },
      });
      await prismaTest.stock.create({
        data: { tenantId: t.id, insumoId: fermentoRuim.id, quantidade: D(1000000), custoMedio: D("0.10") },
      });

      await prismaTest.fichaTecnica.create({
        data: {
          tenantId: t.id,
          insumoId: paoPronto.id,
          rendimento: D(1),
          itens: {
            create: [
              { insumoId: farinhaBoa.id, quantidade: D("1") },
              // 10000 * execucoes(1e8) = 1e12 (13 dígitos): estoura o
              // Decimal(18,6) do razão (máx. 12 dígitos inteiros) de forma
              // determinística, um erro genuíno do Postgres, não um mock.
              { insumoId: fermentoRuim.id, quantidade: D("10000") },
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

    it("recusa quando o tenant não existe, com 404", async () => {
      const req: any = { params: { tenantSlug: "tenant-inexistente" }, query: {} };
      const res = mockRes();
      await listarMovimentos(req, res);

      expect(res.statusCode).toBe(404);
      expect(res.body.error).toBe("Tenant não encontrado.");
    });
  });
});
