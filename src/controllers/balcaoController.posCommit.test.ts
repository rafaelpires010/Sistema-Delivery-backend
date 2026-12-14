import { describe, it, expect, beforeEach, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { registrarVenda } from "./balcaoController";

/**
 * NADA POS-COMMIT PODE VIRAR ERRO PARA O OPERADOR.
 *
 * Com a venda ja commitada (dinheiro na gaveta, estoque baixado), um 500
 * faz o operador refazer a venda: duas vendas e duas baixas de estoque. A
 * regra ja vale para o delivery (`createOrder`); aqui vale para o balcao.
 * O essencial (id, total, forma) sai sempre; impressao e itens sao enfeite.
 */

type ModoDaImpressao = "real" | "rejeita" | "lanca" | "resolve-ok";
let modoDaImpressao: ModoDaImpressao = "real";
vi.mock("./impressoraController", async (importOriginal) => {
  const real = await importOriginal<typeof import("./impressoraController")>();
  return {
    ...real,
    imprimirPedidoDaLoja: (...args: any[]) => {
      if (modoDaImpressao === "lanca") throw new Error("impressora quebrou (sincrono)");
      if (modoDaImpressao === "rejeita") return Promise.reject(new Error("impressora recusou"));
      if (modoDaImpressao === "resolve-ok") return Promise.resolve({ ok: true });
      return (real.imprimirPedidoDaLoja as any)(...args);
    },
  };
});

let montagemLanca = false;
vi.mock("../services/balcao/respostaDaVenda", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/balcao/respostaDaVenda")>();
  return {
    ...real,
    montarItensDaResposta: (...args: any[]) => {
      if (montagemLanca) throw new Error("montagem quebrou");
      return (real.montarItensDaResposta as any)(...args);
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

const SLUG = "test-balcao-poscommit";

async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  const t = tenant.id;
  await limparEstoque();
  await prismaTest.order_Product.deleteMany({ where: { order: { id_tenant: t } } });
  await prismaTest.order_Status.deleteMany({ where: { order: { id_tenant: t } } });
  await prismaTest.order_User.deleteMany({ where: { order: { id_tenant: t } } });
  await prismaTest.impressoraDaLoja.deleteMany({ where: { tenantId: t } });
  await prismaTest.order.deleteMany({ where: { id_tenant: t } });
  await prismaTest.complement.deleteMany({ where: { complements: { id_tenant: t } } });
  await prismaTest.complements.deleteMany({ where: { id_tenant: t } });
  await prismaTest.product.deleteMany({ where: { id_tenant: t } });
  await prismaTest.category.deleteMany({ where: { id_tenant: t } });
  await prismaTest.formasPagamento.deleteMany({ where: { tenantId: t } });

  const categoria = await prismaTest.category.create({ data: { id_tenant: t, nome: "L" } });
  const pix = await prismaTest.formasPagamento.create({
    data: { tenantId: t, nome: "Pix", tipo: "PIX", ativo: true },
  });
  const pao = await prismaTest.insumo.create({
    data: { tenantId: t, nome: "Pão", unidadeBase: "g" },
  });
  await prismaTest.stockLote.create({
    data: {
      tenantId: t, insumoId: pao.id, quantidade: new Prisma.Decimal(1000),
      custoUnitario: new Prisma.Decimal("0.05"), semOrigem: false,
    },
  });
  await prismaTest.stock.create({
    data: { tenantId: t, insumoId: pao.id, quantidade: new Prisma.Decimal(1000) },
  });
  const lanche = await prismaTest.product.create({
    data: { id_tenant: t, id_category: categoria.id, nome: "X-Tudo", preco: 20 },
  });
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: t, productId: lanche.id,
      itens: { create: [{ insumoId: pao.id, quantidade: new Prisma.Decimal(100) }] },
    },
  });
  const molho = await prismaTest.product.create({
    data: { id_tenant: t, id_category: categoria.id, nome: "Molho", preco: 3, isComplement: true },
  });
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: t, nome: "Molhos", min_escolha: 0, max_escolha: 4, max_por_opcao: 2,
      products: { connect: { id: lanche.id } },
    },
  });
  const opcao = await prismaTest.complement.create({
    data: { complementsId: grupo.id, productId: molho.id, precoNoGrupo: null },
  });
  return { tenant, pix, lanche, opcao, pao };
}

async function vender(c: Awaited<ReturnType<typeof cenario>>) {
  const res = mockRes();
  await registrarVenda(
    {
      params: { tenantSlug: SLUG },
      body: {
        formaPagamentoId: c.pix.id,
        itens: [{ productId: c.lanche.id, quantidade: 2, complementIds: [c.opcao.id, c.opcao.id] }],
      },
    } as any,
    res
  );
  return res;
}

/** A venda e UMA no banco, e o estoque baixou UMA vez (2 lanches x 100 g). */
async function conferirVendaUnica(c: Awaited<ReturnType<typeof cenario>>) {
  expect(await prismaTest.order.count({ where: { id_tenant: c.tenant.id } })).toBe(1);
  const estoque = await prismaTest.stock.findFirst({
    where: { tenantId: c.tenant.id, insumoId: c.pao.id },
  });
  expect(estoque!.quantidade.toString()).toBe("800");
}

describe("balcao: nada depois do commit vira erro para o operador", () => {
  beforeEach(() => {
    modoDaImpressao = "resolve-ok";
    montagemLanca = false;
  });

  it("caminho feliz: 201, itens montados e impressao ok", async () => {
    const c = await cenario();
    const res = await vender(c);
    expect(res.statusCode).toBe(201);
    expect(res.body.total).toBe("52.00"); // 2 x (20 + 2 x 3) = 2 x 26
    expect(res.body.impressao).toEqual({ ok: true });
    expect(res.body.itens).toHaveLength(1);
    expect(res.body.itens[0].opcoes[0]).toMatchObject({ nome: "Molho", quantidade: 4 });
    await conferirVendaUnica(c);
  });

  for (const modo of ["lanca", "rejeita"] as const) {
    it(`impressao que ${modo}: 201, venda unica, impressao marcada como falha`, async () => {
      const c = await cenario();
      modoDaImpressao = modo;
      const res = await vender(c);

      expect(res.statusCode).toBe(201);
      expect(res.body.id).toBeGreaterThan(0);
      expect(res.body.total).toBe("52.00");
      expect(res.body.impressao.ok).toBe(false);
      expect(res.body.impressao.erro).toMatch(/impressora/);
      // Os itens nao dependem da impressao.
      expect(res.body.itens).toHaveLength(1);
      await conferirVendaUnica(c);
    });
  }

  it("montagem dos itens que lanca: 201 com o essencial, itens vazios, venda unica", async () => {
    const c = await cenario();
    montagemLanca = true;
    const res = await vender(c);

    expect(res.statusCode).toBe(201);
    expect(res.body.id).toBeGreaterThan(0);
    expect(res.body.total).toBe("52.00");
    expect(res.body.formaPagamento).toBe("Pix");
    expect(res.body.itens).toEqual([]);
    // A impressao nao e arrastada pela montagem.
    expect(res.body.impressao).toEqual({ ok: true });
    await conferirVendaUnica(c);
  });

  it("os dois enfeites falham juntos: ainda 201 e venda unica", async () => {
    const c = await cenario();
    modoDaImpressao = "lanca";
    montagemLanca = true;
    const res = await vender(c);

    expect(res.statusCode).toBe(201);
    expect(res.body.total).toBe("52.00");
    expect(res.body.itens).toEqual([]);
    expect(res.body.impressao.ok).toBe(false);
    await conferirVendaUnica(c);
  });
});
