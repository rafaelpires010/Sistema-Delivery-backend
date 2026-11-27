import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import {
  listarCompras,
  obterCompra,
  registrarCompra,
} from "./compraDeInsumosController";
import { diaDoCaixa } from "../services/financeiro/periodo";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

async function tenantDe(slug: string) {
  return prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
}

async function fornecedorDe(tenantId: number, nome: string) {
  return prismaTest.fornecedor.create({
    data: {
      tenantId, nome, pessoaContato: "C", email: "c@c.com",
      telefone: "1", tipo: "Distribuidor",
    },
  });
}

async function loja(slug = "test-compra") {
  const tenant = await tenantDe(slug);
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  const refri = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Refrigerante", unidadeBase: "ml" },
  });
  return { tenant, queijo, refri };
}

async function registrar(slug: string, body: any) {
  const res = mockRes();
  await registrarCompra({ params: { tenantSlug: slug }, body } as any, res);
  return res;
}

const ONTEM = (() => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return diaDoCaixa(d);
})();

describe("registrar compra", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("grava a nota E o estoque na mesma chamada", async () => {
    const { tenant, queijo, refri } = await loja();

    const res = await registrar(tenant.slug, {
      data: ONTEM,
      itens: [
        { insumoId: queijo.id, quantidade: "2", fatorConversao: "1000", custoTotal: "90" },
        { insumoId: refri.id, quantidade: "3", fatorConversao: "4200", custoTotal: "60" },
      ],
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.itens).toBe(2);
    expect(res.body.total).toBe("150");

    // O documento
    const compra = await prismaTest.compra.findFirstOrThrow({
      include: { itens: { orderBy: { id: "asc" } } },
    });
    expect(compra.itens).toHaveLength(2);
    expect(compra.itens[0].nomeInsumo).toBe("Queijo");
    expect(compra.itens[0].custoTotal.toString()).toBe("90");
    expect(compra.itens[0].custoUnitario.toString()).toBe("0.045");

    // O estoque
    const saldoQueijo = await prismaTest.stock.findUniqueOrThrow({
      where: { insumoId: queijo.id },
    });
    expect(saldoQueijo.quantidade.toString()).toBe("2000");
    const saldoRefri = await prismaTest.stock.findUniqueOrThrow({
      where: { insumoId: refri.id },
    });
    expect(saldoRefri.quantidade.toString()).toBe("12600");
  });

  it("CADA LINHA VIRA UM LOTE, e o item aponta para ele", async () => {
    const { tenant, queijo } = await loja();
    await registrar(tenant.slug, {
      data: ONTEM,
      itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "50" }],
    });

    const item = await prismaTest.compraItem.findFirstOrThrow();
    expect(item.loteId).not.toBeNull();
    const lote = await prismaTest.stockLote.findUniqueOrThrow({
      where: { id: item.loteId! },
    });
    expect(lote.insumoId).toBe(queijo.id);
    expect(lote.custoUnitario.toString()).toBe("0.05");
    expect(lote.semOrigem).toBe(false);
  });

  it("dois preços do mesmo insumo viram DOIS lotes", async () => {
    const { tenant, queijo } = await loja();
    await registrar(tenant.slug, {
      data: ONTEM,
      itens: [
        { insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "40" },
        { insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "60" },
      ],
    });

    const itens = await prismaTest.compraItem.findMany({ orderBy: { id: "asc" } });
    expect(itens[0].loteId).not.toBe(itens[1].loteId);
    const lotes = await prismaTest.stockLote.findMany({
      where: { insumoId: queijo.id, semOrigem: false }, orderBy: { id: "asc" },
    });
    expect(lotes.map((l) => l.custoUnitario.toString())).toEqual(["0.04", "0.06"]);
  });

  it("A DATA DA COMPRA vai para o carimbo do movimento, não a de hoje", async () => {
    const { tenant, queijo } = await loja();
    await registrar(tenant.slug, {
      data: "2026-11-14",
      itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "50" }],
    });

    const mov = await prismaTest.stockMovement.findFirstOrThrow({
      where: { insumoId: queijo.id },
    });
    // É o que o caixa lê: sem isto, a compra de sábado vira despesa de hoje.
    expect(diaDoCaixa(mov.created_at)).toBe("2026-11-14");
  });

  it("grava o fornecedor no cabeçalho e em cada lote", async () => {
    const { tenant, queijo } = await loja();
    const forn = await fornecedorDe(tenant.id, "Atacadão");

    await registrar(tenant.slug, {
      data: ONTEM,
      fornecedorId: forn.id,
      itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "50" }],
    });

    const compra = await prismaTest.compra.findFirstOrThrow();
    expect(compra.fornecedorId).toBe(forn.id);
    const lote = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijo.id, semOrigem: false },
    });
    expect(lote.fornecedorId).toBe(forn.id);
  });

  it("validade da linha vai para o lote, e o FEFO depende disso", async () => {
    const { tenant, queijo } = await loja();
    await registrar(tenant.slug, {
      data: ONTEM,
      itens: [{
        insumoId: queijo.id, quantidade: "1", fatorConversao: "1000",
        custoTotal: "50", validade: "2027-03-15",
      }],
    });

    const lote = await prismaTest.stockLote.findFirstOrThrow({
      where: { insumoId: queijo.id, semOrigem: false },
    });
    expect(lote.validade?.toISOString().slice(0, 10)).toBe("2027-03-15");
  });

  it("confere o total da nota sem impedir a gravação", async () => {
    const { tenant, queijo } = await loja();
    const res = await registrar(tenant.slug, {
      data: ONTEM,
      totalInformado: "55",
      itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "50" }],
    });

    expect(res.statusCode).toBe(201);
    // A diferença é dita, não barrada: quem está com a nota na mão decide.
    expect(res.body.diferenca).toBe("5");
  });

  describe("o cadastro aprende o preço", () => {
    it("insumo SEM preço passa a ter o desta compra", async () => {
      const { tenant, queijo } = await loja();
      expect(
        (await prismaTest.insumo.findUniqueOrThrow({ where: { id: queijo.id } }))
          .custoInformado,
      ).toBeNull();

      await registrar(tenant.slug, {
        data: ONTEM,
        itens: [{ insumoId: queijo.id, quantidade: "2", fatorConversao: "1000", custoTotal: "90" }],
      });

      const depois = await prismaTest.insumo.findUniqueOrThrow({
        where: { id: queijo.id },
      });
      expect(depois.custoInformado?.toString()).toBe("0.045");
    });

    it("insumo QUE JÁ TEM preço não é sobrescrito", async () => {
      const { tenant, queijo } = await loja();
      await prismaTest.insumo.update({
        where: { id: queijo.id }, data: { custoInformado: "0.02" },
      });

      await registrar(tenant.slug, {
        data: ONTEM,
        itens: [{ insumoId: queijo.id, quantidade: "2", fatorConversao: "1000", custoTotal: "90" }],
      });

      // Preço informado à mão é decisão de quem cadastrou; a compra não a
      // desfaz sozinha. O custo médio dos lotes vence os dois no cálculo.
      const depois = await prismaTest.insumo.findUniqueOrThrow({
        where: { id: queijo.id },
      });
      expect(depois.custoInformado?.toString()).toBe("0.02");
    });

    it("BRINDE não vira preço zero no cadastro", async () => {
      const { tenant, queijo } = await loja();
      await registrar(tenant.slug, {
        data: ONTEM,
        itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "0" }],
      });

      const depois = await prismaTest.insumo.findUniqueOrThrow({
        where: { id: queijo.id },
      });
      // Zero afirmaria que o insumo sai de graça, e o custo de todo produto
      // que o usa sairia menor do que é.
      expect(depois.custoInformado).toBeNull();
      // Mas o estoque entrou: o brinde é mercadoria de verdade.
      const saldo = await prismaTest.stock.findUniqueOrThrow({
        where: { insumoId: queijo.id },
      });
      expect(saldo.quantidade.toString()).toBe("1000");
    });

    it("duas linhas do mesmo insumo: média ponderada", async () => {
      const { tenant, queijo } = await loja();
      await registrar(tenant.slug, {
        data: ONTEM,
        itens: [
          { insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "40" },
          { insumoId: queijo.id, quantidade: "3", fatorConversao: "1000", custoTotal: "150" },
        ],
      });

      const depois = await prismaTest.insumo.findUniqueOrThrow({
        where: { id: queijo.id },
      });
      expect(depois.custoInformado?.toString()).toBe("0.0475");
    });

    it("a compra recusada não ensina nada", async () => {
      const { tenant, queijo } = await loja();
      await registrar(tenant.slug, {
        data: ONTEM,
        itens: [
          { insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "40" },
          { insumoId: queijo.id, quantidade: "0", fatorConversao: "1000", custoTotal: "40" },
        ],
      });

      const depois = await prismaTest.insumo.findUniqueOrThrow({
        where: { id: queijo.id },
      });
      expect(depois.custoInformado).toBeNull();
    });
  });

  describe("recusas", () => {
    it("404 em estabelecimento que não existe", async () => {
      const res = await registrar("nao-existe", { data: ONTEM, itens: [] });
      expect(res.statusCode).toBe(404);
    });

    it("400 com a mensagem da leitura", async () => {
      const { tenant } = await loja();
      const res = await registrar(tenant.slug, { data: ONTEM, itens: [] });
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/pelo menos um item/i);
    });

    it("INSUMO DE OUTRO ESTABELECIMENTO é recusado, e nada é gravado", async () => {
      const { tenant } = await loja("test-compra-a");
      const outra = await loja("test-compra-b");

      const res = await registrar(tenant.slug, {
        data: ONTEM,
        itens: [{ insumoId: outra.queijo.id, quantidade: "1", fatorConversao: "1", custoTotal: "10" }],
      });

      expect(res.statusCode).toBe(400);
      expect(await prismaTest.compra.count()).toBe(0);
      expect(await prismaTest.stockMovement.count()).toBe(0);
    });

    it("fornecedor de outro estabelecimento é recusado", async () => {
      const { tenant, queijo } = await loja("test-compra-a");
      const outra = await loja("test-compra-b");
      const forn = await fornecedorDe(outra.tenant.id, "Alheio");

      const res = await registrar(tenant.slug, {
        data: ONTEM,
        fornecedorId: forn.id,
        itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1", custoTotal: "10" }],
      });

      expect(res.statusCode).toBe(400);
      expect(await prismaTest.compra.count()).toBe(0);
    });

    it("UMA LINHA RUIM DERRUBA A NOTA INTEIRA: nada de meia compra", async () => {
      const { tenant, queijo } = await loja();
      const res = await registrar(tenant.slug, {
        data: ONTEM,
        itens: [
          { insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "50" },
          { insumoId: queijo.id, quantidade: "0", fatorConversao: "1000", custoTotal: "50" },
        ],
      });

      expect(res.statusCode).toBe(400);
      expect(await prismaTest.compra.count()).toBe(0);
      expect(await prismaTest.stockMovement.count()).toBe(0);
      expect(await prismaTest.stock.findUnique({ where: { insumoId: queijo.id } })).toBeNull();
    });
  });
});

describe("listar e abrir compras", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("lista da mais recente para a mais antiga, com o total somado", async () => {
    const { tenant, queijo } = await loja();
    await registrar(tenant.slug, {
      data: "2026-11-10",
      itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "40" }],
    });
    await registrar(tenant.slug, {
      data: "2026-11-16",
      itens: [
        { insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "50" },
        { insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "10" },
      ],
    });

    const res = mockRes();
    await listarCompras({ params: { tenantSlug: tenant.slug }, query: {} } as any, res);

    expect(res.body).toHaveLength(2);
    expect(res.body[0].data).toBe("2026-11-16");
    expect(res.body[0].itens).toBe(2);
    expect(res.body[0].total).toBe("60");
    expect(res.body[1].data).toBe("2026-11-10");
  });

  it("filtra por período", async () => {
    const { tenant, queijo } = await loja();
    for (const data of ["2026-11-01", "2026-11-16"]) {
      await registrar(tenant.slug, {
        data,
        itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "10" }],
      });
    }

    const res = mockRes();
    await listarCompras(
      { params: { tenantSlug: tenant.slug }, query: { de: "2026-11-10", ate: "2026-11-30" } } as any,
      res
    );
    expect(res.body).toHaveLength(1);
    expect(res.body[0].data).toBe("2026-11-16");
  });

  it("não mostra compra de outro estabelecimento", async () => {
    const a = await loja("test-compra-a");
    const b = await loja("test-compra-b");
    await registrar(b.tenant.slug, {
      data: ONTEM,
      itens: [{ insumoId: b.queijo.id, quantidade: "1", fatorConversao: "1", custoTotal: "10" }],
    });

    const res = mockRes();
    await listarCompras({ params: { tenantSlug: a.tenant.slug }, query: {} } as any, res);
    expect(res.body).toHaveLength(0);
  });

  it("abre a nota inteira", async () => {
    const { tenant, queijo } = await loja();
    const criada = await registrar(tenant.slug, {
      data: "2026-11-16",
      observacao: "nota 1234",
      itens: [{
        insumoId: queijo.id, quantidade: "2", fatorConversao: "1000",
        custoTotal: "90", validade: "2027-01-10",
      }],
    });

    const res = mockRes();
    await obterCompra(
      { params: { tenantSlug: tenant.slug, id: String(criada.body.id) } } as any,
      res
    );

    expect(res.body.data).toBe("2026-11-16");
    expect(res.body.observacao).toBe("nota 1234");
    expect(res.body.itens[0].nome).toBe("Queijo");
    expect(res.body.itens[0].quantidade).toBe("2");
    expect(res.body.itens[0].quantidadeEmUnidadeBase).toBe("2000");
    expect(res.body.itens[0].custoUnitario).toBe("0.045");
    expect(res.body.itens[0].validade).toBe("2027-01-10");
  });

  it("GUARDA O NOME DA ÉPOCA quando o insumo é renomeado depois", async () => {
    const { tenant, queijo } = await loja();
    const criada = await registrar(tenant.slug, {
      data: ONTEM,
      itens: [{ insumoId: queijo.id, quantidade: "1", fatorConversao: "1000", custoTotal: "50" }],
    });
    await prismaTest.insumo.update({
      where: { id: queijo.id }, data: { nome: "Mussarela peça" },
    });

    const res = mockRes();
    await obterCompra(
      { params: { tenantSlug: tenant.slug, id: String(criada.body.id) } } as any,
      res
    );
    // Os dois são verdade: o que estava na nota e o que o insumo é hoje.
    expect(res.body.itens[0].nomeNaNota).toBe("Queijo");
    expect(res.body.itens[0].nome).toBe("Mussarela peça");
  });

  it("404 na compra de outro estabelecimento", async () => {
    const a = await loja("test-compra-a");
    const b = await loja("test-compra-b");
    const criada = await registrar(b.tenant.slug, {
      data: ONTEM,
      itens: [{ insumoId: b.queijo.id, quantidade: "1", fatorConversao: "1", custoTotal: "10" }],
    });

    const res = mockRes();
    await obterCompra(
      { params: { tenantSlug: a.tenant.slug, id: String(criada.body.id) } } as any,
      res
    );
    expect(res.statusCode).toBe(404);
  });

  it("400 em id que não é id", async () => {
    const { tenant } = await loja();
    const res = mockRes();
    await obterCompra({ params: { tenantSlug: tenant.slug, id: "abc" } } as any, res);
    expect(res.statusCode).toBe(400);
  });
});
