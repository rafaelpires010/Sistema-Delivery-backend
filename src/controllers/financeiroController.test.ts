import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import {
  criarDespesaFixa,
  criarLancamento,
  estornarConta,
  listarContas,
  listarDespesasFixas,
  listarRegras,
  obterFluxo,
  obterPrecificacao,
  obterResultado,
  salvarParametrosDePreco,
  pagarConta,
  salvarRegra,
} from "./financeiroController";
import {
  hoje as diaDeHoje,
  primeiroDoMes,
  somarDias,
  ultimoDoMes,
} from "../services/financeiro/periodo";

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
  res.send = () => res;
  return res;
}

const SLUG = "test-financeiro";
const HOJE = diaDeHoje();
const MES = primeiroDoMes(HOJE);
const FIM_DO_MES = ultimoDoMes(HOJE);

/** Um instante às 19h de São Paulo (22h UTC) no dia pedido. */
const as19h = (dia: string) => new Date(`${dia}T22:00:00.000Z`);

async function loja() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });

  // O estoque entra no fluxo de caixa (ENTRADA_COMPRA vira saida), entao
  // sobra de um teste anterior aparece como R$ 40 de saida no proximo. O
  // TRUNCATE tambem contorna o trigger append-only de StockMovement.
  await limparEstoque();

  // Ordem importa: Lancamento aponta para DespesaFixa e CategoriaFinanceira.
  await prismaTest.lancamento.deleteMany({ where: { tenantId: tenant.id } });
  await prismaTest.despesaFixa.deleteMany({ where: { tenantId: tenant.id } });
  await prismaTest.categoriaFinanceira.deleteMany({ where: { tenantId: tenant.id } });
  await prismaTest.regraDeRecebimento.deleteMany({ where: { tenantId: tenant.id } });
  await prismaTest.parametrosDePreco.deleteMany({ where: { tenantId: tenant.id } });

  // Order_Product antes de Order: a FK e RESTRICT, nao CASCADE. E Product
  // depois dos itens, porque Order_Product tambem aponta para ele.
  await prismaTest.order_Product.deleteMany({
    where: { order: { id_tenant: tenant.id } },
  });
  await prismaTest.order.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: tenant.id } });

  let forma = await prismaTest.formasPagamento.findFirst({
    where: { tenantId: tenant.id },
  });
  if (!forma) {
    forma = await prismaTest.formasPagamento.create({
      data: { tenantId: tenant.id, nome: "Credito", tipo: "cartao" },
    });
  }

  return { tenant, forma };
}

async function pedido(
  tenantId: number,
  formaPagamentoId: number,
  p: { dia: string; preco: number; status?: string; origem?: string; isTest?: boolean }
) {
  return prismaTest.order.create({
    data: {
      id_tenant: tenantId,
      formaPagamentoId,
      troco: 0,
      shippingPrice: 0,
      preco: p.preco,
      subtotal: p.preco,
      status: p.status ?? "delivered",
      origem: p.origem ?? "DELIVERY",
      isTest: p.isTest ?? false,
      tempo_estimado: 30,
      dataHora_order: as19h(p.dia),
    },
  });
}

const req = (p: { query?: any; body?: any; params?: any } = {}) =>
  ({
    params: { tenantSlug: SLUG, ...(p.params ?? {}) },
    query: p.query ?? {},
    body: p.body ?? {},
  }) as any;

async function fluxo(de = MES, ate = FIM_DO_MES) {
  const res = mockRes();
  await obterFluxo(req({ query: { de, ate } }), res);
  return res;
}

describe("fluxo de caixa", () => {
  beforeEach(async () => {
    await loja();
  });

  it("soma as vendas concluídas do período", async () => {
    const { tenant, forma } = await loja();
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 100 });
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 50 });

    const res = await fluxo();
    expect(res.statusCode).toBe(200);
    expect(res.body.entradas).toBe("150.00");
    expect(res.body.saldoFinal).toBe("150.00");
  });

  /**
   * A exclusão que mais engana, e a que o Relatório atual não faz: pedido de
   * teste tem valor e status normais. Nesta loja, 7 de 10 pedidos são teste.
   */
  it("pedido de teste não entra no caixa", async () => {
    const { tenant, forma } = await loja();
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 100 });
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 999, isTest: true });

    expect((await fluxo()).body.entradas).toBe("100.00");
  });

  it("pedido cancelado não entra no caixa", async () => {
    const { tenant, forma } = await loja();
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 100 });
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 70, status: "cancelled" });

    expect((await fluxo()).body.entradas).toBe("100.00");
  });

  /** Vender R$ 100 no crédito hoje é ter R$ 97 daqui a trinta dias. */
  it("prazo e taxa adiam e reduzem o dinheiro da venda", async () => {
    const { tenant, forma } = await loja();
    await salvarRegra(
      req({
        body: {
          escopo: "FORMA_PAGAMENTO",
          chave: String(forma.id),
          prazoDias: 30,
          taxaPercentual: "3",
        },
      }),
      mockRes()
    );
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 100 });

    const res = await fluxo(MES, somarDias(HOJE, 60));
    // Hoje não entrou nada: o dinheiro só cai em D+30.
    expect(res.body.entradas).toBe("0.00");
    expect(res.body.aReceber).toBe("97.00");
    expect(res.body.taxas).toBe("3.00");
    expect(res.body.saldoProjetado).toBe("97.00");
  });

  /** O canal manda: num pedido de iFood quem repassa é o iFood. */
  it("regra de canal vence a da forma de pagamento", async () => {
    const { tenant, forma } = await loja();
    await salvarRegra(
      req({ body: { escopo: "FORMA_PAGAMENTO", chave: String(forma.id), prazoDias: 30, taxaPercentual: "3" } }),
      mockRes()
    );
    await salvarRegra(
      req({ body: { escopo: "CANAL", chave: "IFOOD", prazoDias: 0, taxaPercentual: "27" } }),
      mockRes()
    );
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 100, origem: "IFOOD" });

    const res = await fluxo();
    expect(res.body.entradas).toBe("73.00");
    expect(res.body.taxas).toBe("27.00");
  });

  it("avisa quais canais estão sem regra de recebimento", async () => {
    const { tenant, forma } = await loja();
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 10, origem: "IFOOD" });
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 10, origem: "DELIVERY" });
    await salvarRegra(
      req({ body: { escopo: "CANAL", chave: "IFOOD", prazoDias: 14, taxaPercentual: "27" } }),
      mockRes()
    );

    expect((await fluxo()).body.canaisSemRegra).toEqual(["DELIVERY"]);
  });

  /**
   * A tela de configuração precisa listar o canal ANTES do primeiro pedido
   * real dele — senão a comissão do iFood só pode ser cadastrada depois que
   * um pedido de verdade já entrou no caixa pelo valor cheio.
   */
  it("o aviso de canal sem regra ignora canais que só tiveram pedido de teste", async () => {
    const { tenant, forma } = await loja();
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 10, origem: "DELIVERY" });
    await pedido(tenant.id, forma.id, { dia: HOJE, preco: 10, origem: "IFOOD", isTest: true });

    // O aviso olha só o que distorce o saldo agora.
    expect((await fluxo()).body.canaisSemRegra).toEqual(["DELIVERY"]);

    // A configuração oferece os dois, porque os dois existem.
    const regras = mockRes();
    await listarRegras(req(), regras);
    expect(regras.body.canais.map((c: any) => c.chave).sort()).toEqual([
      "DELIVERY",
      "IFOOD",
    ]);
  });

  it("a compra lançada no estoque vira saída sem ninguém digitar de novo", async () => {
    const { tenant } = await loja();
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Carne", unidadeBase: "g" },
    });
    await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "ENTRADA_COMPRA",
        quantidade: new Prisma.Decimal("1000"),
        custoUnitario: new Prisma.Decimal("0.04"),
        saldoApos: new Prisma.Decimal("1000"),
      },
    });

    const res = await fluxo();
    expect(res.body.saidas).toBe("40.00");
    expect(
      res.body.movimentos.some((m: any) => m.origem === "COMPRA_INSUMO")
    ).toBe(true);
  });

  it("lançamento em aberto fica fora do saldo e aparece como a pagar", async () => {
    await loja();
    await criarLancamento(
      req({
        body: {
          tipo: "SAIDA",
          descricao: "Contador",
          valor: "450,00",
          vencimento: FIM_DO_MES,
        },
      }),
      mockRes()
    );

    const res = await fluxo();
    expect(res.body.saidas).toBe("0.00");
    expect(res.body.aPagar).toBe("450.00");
    expect(res.body.saldoProjetado).toBe("-450.00");
  });

  it("recusa período invertido e período maior que um ano", async () => {
    await loja();
    const a = mockRes();
    await obterFluxo(req({ query: { de: "2026-03-31", ate: "2026-03-01" } }), a);
    expect(a.statusCode).toBe(400);

    const b = mockRes();
    await obterFluxo(req({ query: { de: "2026-01-01", ate: "2027-06-01" } }), b);
    expect(b.statusCode).toBe(400);
  });

  /** Data inválida que vira "mês atual" faz ler o mês errado sem perceber. */
  it("data malformada é erro, não volta para o padrão", async () => {
    await loja();
    const res = mockRes();
    await obterFluxo(req({ query: { de: "01/03/2026", ate: "2026-03-31" } }), res);
    expect(res.statusCode).toBe(400);
  });
});

describe("dívidas fixas e contas a pagar", () => {
  beforeEach(async () => {
    await loja();
  });

  async function aluguel(valor = "2500,00", dia = 5) {
    const res = mockRes();
    await criarDespesaFixa(
      req({
        body: {
          nome: "Aluguel",
          valor,
          diaVencimento: dia,
          inicio: `${MES.slice(0, 7)}-01`,
        },
      }),
      res
    );
    return res.body.id as number;
  }

  it("a dívida fixa gera a conta do mês sem virar linha no banco", async () => {
    await loja();
    await aluguel();

    const res = mockRes();
    await listarContas(req({ query: { de: MES, ate: FIM_DO_MES } }), res);

    const conta = res.body.contas.find((c: any) => c.descricao === "Aluguel");
    expect(conta).toBeDefined();
    expect(conta.lancamentoId).toBeNull();
    expect(conta.valor).toBe("2500.00");
    expect(conta.competencia).toBe(MES);
    // Nada foi gravado: a ocorrência é calculada.
    expect(await prismaTest.lancamento.count()).toBe(0);
  });

  it("dar baixa cria a linha e a conta sai da lista de abertas", async () => {
    await loja();
    const id = await aluguel();

    const baixa = mockRes();
    await pagarConta(
      req({ body: { despesaFixaId: id, competencia: MES, pagoEm: HOJE } }),
      baixa
    );
    expect(baixa.statusCode).toBe(201);

    const res = mockRes();
    await listarContas(req({ query: { de: MES, ate: FIM_DO_MES } }), res);
    expect(res.body.contas.filter((c: any) => c.descricao === "Aluguel")).toHaveLength(0);

    // E agora pesa no caixa — ainda identificada como dívida fixa, e não
    // como um lançamento qualquer.
    const f = await fluxo();
    expect(f.body.saidas).toBe("2500.00");
    const linha = f.body.movimentos.find((m: any) => m.descricao === "Aluguel");
    expect(linha.origem).toBe("DESPESA_FIXA");
    expect(linha.realizado).toBe(true);
  });

  /**
   * O índice único (despesaFixaId, competencia) é o que impede pagar o
   * aluguel de março duas vezes — inclusive com dois cliques simultâneos.
   */
  it("não deixa baixar a mesma competência duas vezes", async () => {
    await loja();
    const id = await aluguel();

    await pagarConta(req({ body: { despesaFixaId: id, competencia: MES } }), mockRes());
    const segunda = mockRes();
    await pagarConta(req({ body: { despesaFixaId: id, competencia: MES } }), segunda);

    expect(segunda.statusCode).toBe(409);
    expect(await prismaTest.lancamento.count()).toBe(1);
  });

  /** Conta de luz vem diferente do previsto: paga-se o que veio. */
  it("a baixa aceita um valor diferente do previsto", async () => {
    await loja();
    const id = await aluguel("300,00");

    await pagarConta(
      req({ body: { despesaFixaId: id, competencia: MES, valor: "347,91" } }),
      mockRes()
    );

    const gravado = await prismaTest.lancamento.findFirstOrThrow();
    expect(gravado.valor.toFixed(2)).toBe("347.91");
    // O molde não muda: o mês que vem volta a prever 300.
    const fixas = mockRes();
    await listarDespesasFixas(req(), fixas);
    expect(fixas.body.despesas[0].valor).toBe("300.00");
  });

  it("estornar devolve a conta para em aberto sem apagá-la", async () => {
    await loja();
    const id = await aluguel();
    const baixa = mockRes();
    await pagarConta(req({ body: { despesaFixaId: id, competencia: MES } }), baixa);

    const estorno = mockRes();
    await estornarConta(req({ params: { id: String(baixa.body.id) } }), estorno);
    expect(estorno.statusCode).toBe(204);

    const lancamento = await prismaTest.lancamento.findFirstOrThrow();
    expect(lancamento.pagoEm).toBeNull();
  });

  /**
   * Conta atrasada não deixa de ser devida por o mês ter virado, e a lista
   * que a esconde é a razão de ela continuar atrasada.
   */
  it("conta vencida aparece mesmo sendo de antes do período", async () => {
    await loja();
    await criarLancamento(
      req({
        body: {
          tipo: "SAIDA",
          descricao: "Boleto atrasado",
          valor: "80,00",
          vencimento: somarDias(HOJE, -40),
        },
      }),
      mockRes()
    );

    const res = mockRes();
    await listarContas(req({ query: { de: MES, ate: FIM_DO_MES } }), res);
    const conta = res.body.contas.find((c: any) => c.descricao === "Boleto atrasado");
    expect(conta).toBeDefined();
    expect(Number(res.body.totalVencido)).toBeGreaterThanOrEqual(80);
  });

  it("despesa encerrada para de gerar conta", async () => {
    await loja();
    const res = mockRes();
    await criarDespesaFixa(
      req({
        body: {
          nome: "Internet antiga",
          valor: "120,00",
          diaVencimento: 10,
          inicio: "2026-01-01",
          fim: somarDias(MES, -1),
        },
      }),
      res
    );
    expect(res.statusCode).toBe(201);

    const contas = mockRes();
    await listarContas(req({ query: { de: MES, ate: FIM_DO_MES } }), contas);
    expect(
      contas.body.contas.filter((c: any) => c.descricao === "Internet antiga")
    ).toHaveLength(0);
  });

  /**
   * Regressao: `Number(null)` e zero e `Number.isInteger(0)` e verdadeiro,
   * entao "sem categoria" virava `categoriaId: 0` e o banco recusava com
   * violacao de chave estrangeira. O formulario estava certo; a coercao e
   * que inventava um id que nao existe.
   */
  it("categoria vazia grava sem categoria, e não como id zero", async () => {
    await loja();
    for (const categoriaId of [null, undefined, "", 0]) {
      const res = mockRes();
      await criarDespesaFixa(
        req({
          body: {
            nome: `Sem categoria ${String(categoriaId)}`,
            valor: "100,00",
            diaVencimento: 5,
            inicio: MES,
            categoriaId,
          },
        }),
        res,
      );
      expect(res.statusCode, `categoriaId ${String(categoriaId)}`).toBe(201);
    }

    const gravadas = await prismaTest.despesaFixa.findMany({
      where: { nome: { startsWith: "Sem categoria" } },
      select: { categoriaId: true },
    });
    expect(gravadas).toHaveLength(4);
    expect(gravadas.every((d) => d.categoriaId === null)).toBe(true);
  });

  it("lançamento com categoria vazia também grava", async () => {
    await loja();
    const res = mockRes();
    await criarLancamento(
      req({
        body: {
          tipo: "SAIDA",
          descricao: "Avulso",
          valor: "10,00",
          vencimento: HOJE,
          categoriaId: null,
          fornecedorId: null,
        },
      }),
      res,
    );
    expect(res.statusCode).toBe(201);
    const gravado = await prismaTest.lancamento.findFirstOrThrow();
    expect(gravado.categoriaId).toBeNull();
    expect(gravado.fornecedorId).toBeNull();
  });

  it("recusa dia de vencimento fora de 1 a 31 e encerramento antes do início", async () => {
    await loja();
    const a = mockRes();
    await criarDespesaFixa(
      req({ body: { nome: "X", valor: "10", diaVencimento: 32, inicio: MES } }),
      a
    );
    expect(a.statusCode).toBe(400);

    const b = mockRes();
    await criarDespesaFixa(
      req({
        body: { nome: "X", valor: "10", diaVencimento: 5, inicio: MES, fim: somarDias(MES, -5) },
      }),
      b
    );
    expect(b.statusCode).toBe(400);
  });

  it("recusa valor zero ou negativo", async () => {
    await loja();
    for (const valor of ["0", "0,00", "-10", "abc", ""]) {
      const res = mockRes();
      await criarLancamento(
        req({ body: { tipo: "SAIDA", descricao: "X", valor, vencimento: HOJE } }),
        res
      );
      expect(res.statusCode, `valor ${valor}`).toBe(400);
    }
  });

  it("soma o custo mensal das dívidas fixas ativas", async () => {
    await loja();
    await aluguel("2500,00");
    await criarDespesaFixa(
      req({ body: { nome: "Internet", valor: "199,90", diaVencimento: 15, inicio: MES } }),
      mockRes()
    );

    const res = mockRes();
    await listarDespesasFixas(req(), res);
    expect(res.body.totalMensal).toBe("2699.90");
  });
});

describe("resultado e precificação", () => {
  beforeEach(async () => {
    await loja();
  });

  /**
   * Monta uma loja que de fato vende alguma coisa:
   *   Carne 0,04/g (lote) · Pão 1,50/un (lote)
   *   Lanche = 100 g de carne + 1 pão = R$ 5,50 de custo, vendido a R$ 20
   */
  async function comProduto(preco = 20) {
    const { tenant, forma } = await loja();
    const categoria = await prismaTest.category.create({
      data: { id_tenant: tenant.id, nome: "Lanches" },
    });

    const carne = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Carne", unidadeBase: "g" },
    });
    const pao = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Pao", unidadeBase: "un" },
    });
    const lote = (insumoId: number, qtd: string, custo: string) =>
      prismaTest.stockLote.create({
        data: {
          tenantId: tenant.id,
          insumoId,
          quantidade: new Prisma.Decimal(qtd),
          custoUnitario: new Prisma.Decimal(custo),
          semOrigem: false,
        },
      });
    await lote(carne.id, "100000", "0.04");
    await lote(pao.id, "1000", "1.50");

    const produto = await prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Lanche", preco },
    });
    await prismaTest.fichaTecnica.create({
      data: {
        tenantId: tenant.id,
        productId: produto.id,
        itens: {
          create: [
            { insumoId: carne.id, quantidade: new Prisma.Decimal(100) },
            { insumoId: pao.id, quantidade: new Prisma.Decimal(1) },
          ],
        },
      },
    });

    return { tenant, forma, produto };
  }

  async function venda(
    tenantId: number,
    formaPagamentoId: number,
    produtoId: number,
    p: { dia: string; preco: number; quantidade?: number; origem?: string },
  ) {
    const o = await pedido(tenantId, formaPagamentoId, {
      dia: p.dia,
      preco: p.preco,
      origem: p.origem,
    });
    await prismaTest.order_Product.create({
      data: {
        id_order: o.id,
        id_produto: produtoId,
        nome_produto: "Lanche",
        preco_produto: p.preco,
        quantidade: p.quantidade ?? 1,
      },
    });
    return o;
  }

  const resultado = async (de = MES, ate = FIM_DO_MES) => {
    const res = mockRes();
    await obterResultado(req({ query: { de, ate } }), res);
    return res;
  };

  // ---------------- RESULTADO ----------------

  it("desce de receita a lucro líquido com dados reais", async () => {
    const { tenant, forma, produto } = await comProduto();
    await venda(tenant.id, forma.id, produto.id, { dia: HOJE, preco: 20 });
    await criarDespesaFixa(
      req({ body: { nome: "Aluguel", valor: "10,00", diaVencimento: 5, inicio: MES } }),
      mockRes(),
    );

    const r = await resultado();
    expect(r.statusCode).toBe(200);
    expect(r.body.receitaDeVendas).toBe("20.00");
    expect(r.body.cmv).toBe("5.50"); // 100 x 0,04 + 1 x 1,50
    expect(r.body.lucroBruto).toBe("14.50");
    expect(r.body.despesasFixas).toBe("10.00");
    expect(r.body.lucroLiquido).toBe("4.50");
    expect(r.body.margemLiquida).toBe("22.5");
    expect(r.body.custoPorPrecoDeHoje).toBe(true);
  });

  it("a taxa do canal vira dedução antes do lucro", async () => {
    const { tenant, forma, produto } = await comProduto();
    await salvarRegra(
      req({ body: { escopo: "CANAL", chave: "IFOOD", prazoDias: 30, taxaPercentual: "27" } }),
      mockRes(),
    );
    await venda(tenant.id, forma.id, produto.id, {
      dia: HOJE,
      preco: 100,
      origem: "IFOOD",
    });

    const r = await resultado();
    expect(r.body.receitaDeVendas).toBe("100.00");
    expect(r.body.deducoes).toBe("27.00");
    expect(r.body.receitaLiquida).toBe("73.00");
  });

  /**
   * A linha que mais se erra: comprar carne não empobrece a loja, troca
   * dinheiro por estoque. Somar a compra como despesa contaria o mesmo
   * dinheiro duas vezes — na compra e no CMV da venda.
   */
  it("compra de insumo não vira despesa no resultado", async () => {
    const { tenant, forma, produto } = await comProduto();
    await venda(tenant.id, forma.id, produto.id, { dia: HOJE, preco: 20 });
    const insumo = await prismaTest.insumo.findFirstOrThrow({
      where: { tenantId: tenant.id, nome: "Carne" },
    });
    await prismaTest.stockMovement.create({
      data: {
        tenantId: tenant.id,
        insumoId: insumo.id,
        tipo: "ENTRADA_COMPRA",
        quantidade: new Prisma.Decimal("10000"),
        custoUnitario: new Prisma.Decimal("0.04"),
        saldoApos: new Prisma.Decimal("10000"),
      },
    });

    const r = await resultado();
    expect(r.body.comprasDeInsumo).toBe("400.00");
    // O lucro não muda: a compra não é despesa.
    expect(r.body.lucroLiquido).toBe("14.50");
  });

  it("produto sem receita deixa o lucro indisponível, e não inflado", async () => {
    const { tenant, forma } = await loja();
    const categoria = await prismaTest.category.create({
      data: { id_tenant: tenant.id, nome: "X" },
    });
    const p = await prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: categoria.id, nome: "Sem ficha", preco: 30 },
    });
    await venda(tenant.id, forma.id, p.id, { dia: HOJE, preco: 30 });

    const r = await resultado();
    expect(r.body.receitaDeVendas).toBe("30.00");
    expect(r.body.cmv).toBeNull();
    expect(r.body.lucroLiquido).toBeNull();
    expect(r.body.itensComCusto).toBe(0);
    expect(r.body.itensVendidos).toBe(1);
  });

  it("pedido de teste e cancelado ficam fora do resultado", async () => {
    const { tenant, forma, produto } = await comProduto();
    await venda(tenant.id, forma.id, produto.id, { dia: HOJE, preco: 20 });
    const teste = await pedido(tenant.id, forma.id, { dia: HOJE, preco: 999, isTest: true });
    const cancelado = await pedido(tenant.id, forma.id, {
      dia: HOJE,
      preco: 777,
      status: "cancelled",
    });
    expect(teste.id).toBeTypeOf("number");
    expect(cancelado.id).toBeTypeOf("number");

    expect((await resultado()).body.receitaDeVendas).toBe("20.00");
  });

  it("mês parado mostra o prejuízo das fixas", async () => {
    await loja();
    await criarDespesaFixa(
      req({ body: { nome: "Aluguel", valor: "2500,00", diaVencimento: 5, inicio: MES } }),
      mockRes(),
    );

    const r = await resultado();
    expect(r.body.receitaDeVendas).toBe("0.00");
    expect(r.body.cmv).toBe("0.00");
    expect(r.body.lucroLiquido).toBe("-2500.00");
    expect(r.body.margemLiquida).toBeNull();
  });

  // ---------------- PRECIFICACAO ----------------

  const precificacao = async (query: any = {}) => {
    const res = mockRes();
    await obterPrecificacao(req({ query }), res);
    return res;
  };

  it("sugere preço dividindo, não multiplicando", async () => {
    const { tenant, forma, produto } = await comProduto();
    // Faturamento de 1.000 no período e fixos de 200 = 20% de fixos.
    await venda(tenant.id, forma.id, produto.id, { dia: HOJE, preco: 1000 });
    await criarDespesaFixa(
      req({ body: { nome: "Aluguel", valor: "200,00", diaVencimento: 5, inicio: MES } }),
      mockRes(),
    );

    const r = await precificacao({ margem: "20" });
    expect(r.statusCode).toBe(200);
    expect(r.body.base.percentuais.fixos).toBe("20.00");
    expect(r.body.base.viavel).toBe(true);

    const linha = r.body.produtos.find((p: any) => p.nome === "Lanche");
    expect(linha.custoVariavel).toBe("5.50");
    // 5,50 / (1 - 0,20 - 0,20) = 9,17 — e NAO 5,50 x 1,40 = 7,70.
    expect(linha.precoSugerido).toBe("9.17");
  });

  it("a margem da query previsualiza sem gravar", async () => {
    const { tenant, forma, produto } = await comProduto();
    await venda(tenant.id, forma.id, produto.id, { dia: HOJE, preco: 1000 });

    const a = await precificacao({ margem: "10" });
    const b = await precificacao({ margem: "50" });
    expect(Number(a.body.produtos[0].precoSugerido)).toBeLessThan(
      Number(b.body.produtos[0].precoSugerido),
    );
    // Nada foi gravado: o padrão continua 20%.
    expect(a.body.parametros.margemDesejada).toBe("20.00");
  });

  /**
   * Com custo fixo a ratear e sem faturamento de referência, calcular com
   * fixos 0% devolveria um preço que ignora o aluguel inteiro — e é
   * justamente o preço que alguém usaria.
   */
  it("sem faturamento de referência não inventa preço", async () => {
    await comProduto();
    await criarDespesaFixa(
      req({ body: { nome: "Aluguel", valor: "2500,00", diaVencimento: 5, inicio: MES } }),
      mockRes(),
    );

    const r = await precificacao({ margem: "20" });
    expect(r.body.base.semBaseParaFixos).toBe(true);
    expect(r.body.base.viavel).toBe(false);
    expect(r.body.produtos[0].precoSugerido).toBeNull();
  });

  it("faturamento informado destrava o rateio", async () => {
    await comProduto();
    await criarDespesaFixa(
      req({ body: { nome: "Aluguel", valor: "2000,00", diaVencimento: 5, inicio: MES } }),
      mockRes(),
    );
    const salvo = mockRes();
    await salvarParametrosDePreco(
      req({
        body: {
          margemDesejada: "20",
          impostoPercentual: "0",
          faturamentoBase: "10000,00",
        },
      }),
      salvo,
    );
    expect(salvo.statusCode).toBe(200);

    const r = await precificacao();
    expect(r.body.base.usandoFaturamentoInformado).toBe(true);
    expect(r.body.base.percentuais.fixos).toBe("20.00"); // 2000 / 10000
    expect(r.body.produtos[0].precoSugerido).toBe("9.17");
  });

  it("percentuais somando 100% não produzem preço", async () => {
    const { tenant, forma, produto } = await comProduto();
    await venda(tenant.id, forma.id, produto.id, { dia: HOJE, preco: 1000 });
    await criarDespesaFixa(
      req({ body: { nome: "Aluguel", valor: "600,00", diaVencimento: 5, inicio: MES } }),
      mockRes(),
    );

    const r = await precificacao({ margem: "45" }); // 60% + 45% = 105%
    expect(r.body.base.viavel).toBe(false);
    expect(r.body.produtos[0].precoSugerido).toBeNull();
  });

  it("marca prejuízo no produto que não cobre as contas", async () => {
    const { tenant, forma, produto } = await comProduto(6);
    await venda(tenant.id, forma.id, produto.id, { dia: HOJE, preco: 1000 });
    await criarDespesaFixa(
      req({ body: { nome: "Aluguel", valor: "300,00", diaVencimento: 5, inicio: MES } }),
      mockRes(),
    );

    const linha = (await precificacao({ margem: "10" })).body.produtos.find(
      (p: any) => p.nome === "Lanche",
    );
    // custo 5,50 em preco 6,00 = 91,7% do preco, mais 30% de fixos.
    expect(linha.prejuizo).toBe(true);
    expect(Number(linha.margemAtual)).toBeLessThan(0);
  });

  it("recusa margem e imposto fora de 0 a 99,99", async () => {
    await loja();
    for (const body of [
      { margemDesejada: "100", impostoPercentual: "0" },
      { margemDesejada: "-5", impostoPercentual: "0" },
      { margemDesejada: "20", impostoPercentual: "150" },
      { margemDesejada: "abc", impostoPercentual: "0" },
    ]) {
      const res = mockRes();
      await salvarParametrosDePreco(req({ body }), res);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it("faturamento vazio significa usar o medido", async () => {
    await loja();
    const res = mockRes();
    await salvarParametrosDePreco(
      req({
        body: {
          margemDesejada: "25",
          impostoPercentual: "0",
          faturamentoBase: "",
          taxaMediaPercentual: "",
        },
      }),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.faturamentoBase).toBeNull();
    expect(res.body.taxaMediaPercentual).toBeNull();
  });
});
