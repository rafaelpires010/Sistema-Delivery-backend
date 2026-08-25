import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import {
  obterFicha,
  salvarFicha,
  salvarFichaDeInsumo,
} from "./fichaTecnicaController";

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

async function montarProduto(tenantId: number, nome = "Pizza") {
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenantId, nome: "Cat" },
  });
  return prismaTest.product.create({
    data: { id_tenant: tenantId, id_category: cat.id, nome, preco: 10 },
  });
}

async function montarInsumo(tenantId: number, nome: string) {
  return prismaTest.insumo.create({
    data: { tenantId, nome, unidadeBase: "g" },
  });
}

describe("fichaTecnicaController", () => {
  beforeEach(async () => {
    // limparEstoque zera Insumo/FichaTecnica(Item)/Stock/StockMovement.
    // Tenant/Product/Category ficam de fora de propósito (outros arquivos
    // de teste também usam o banco compartilhado); cada teste aqui cria
    // seu próprio Product e Insumo, então produtos "orfãos" de execuções
    // anteriores não afetam nenhuma asserção.
    await limparEstoque();
  });

  describe("salvarFicha (ficha de produto)", () => {
    it("DÍVIDA 1 — recusa insumo de outro tenant com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const t2 = await montarTenant("test-ficha-t2");
      const produto = await montarProduto(t1.id);
      const insumoDeOutroTenant = await montarInsumo(t2.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        body: {
          itens: [{ insumoId: insumoDeOutroTenant.id, quantidade: "100" }],
        },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Insumo inexistente ou de outro tenant.");

      const ficha = await prismaTest.fichaTecnica.findFirst({
        where: { productId: produto.id },
      });
      expect(ficha).toBeNull();
    });

    it("DÍVIDA 2 — grava productId preenchido com insumoId nulo", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        body: { itens: [{ insumoId: queijo.id, quantidade: "100" }] },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      expect(res.statusCode).toBe(200);
      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { productId: produto.id },
      });
      expect(ficha.productId).toBe(produto.id);
      expect(ficha.insumoId).toBeNull();
    });

    it("DÍVIDA 3 — grava rendimento 1 mesmo se o corpo tentasse outro valor", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        // rendimento não é um campo aceito por salvarFicha — mesmo
        // presente no corpo, não deve influenciar o valor gravado.
        body: {
          rendimento: "2",
          itens: [{ insumoId: queijo.id, quantidade: "100" }],
        },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { productId: produto.id },
      });
      expect(ficha.rendimento.toString()).toBe("1");
    });

    it("recusa quantidade <= 0 com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
        body: { itens: [{ insumoId: queijo.id, quantidade: "0" }] },
      };
      const res = mockRes();
      await salvarFicha(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Quantidade deve ser maior que zero.");
    });

    it("upsert substitui os itens antigos pelos novos", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");
      const molho = await montarInsumo(t1.id, "Molho");

      const res1 = mockRes();
      await salvarFicha(
        {
          params: { tenantSlug: t1.slug, productId: String(produto.id) },
          body: { itens: [{ insumoId: queijo.id, quantidade: "100" }] },
        } as any,
        res1
      );
      expect(res1.statusCode).toBe(200);

      const res2 = mockRes();
      await salvarFicha(
        {
          params: { tenantSlug: t1.slug, productId: String(produto.id) },
          body: { itens: [{ insumoId: molho.id, quantidade: "50" }] },
        } as any,
        res2
      );
      expect(res2.statusCode).toBe(200);

      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { productId: produto.id },
        include: { itens: true },
      });
      expect(ficha.itens).toHaveLength(1);
      expect(ficha.itens[0].insumoId).toBe(molho.id);
    });
  });

  describe("obterFicha", () => {
    it("retorna itens vazios quando não há ficha cadastrada", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
      };
      const res = mockRes();
      await obterFicha(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.itens).toEqual([]);
    });

    it("retorna os itens com nome e unidade do insumo", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const produto = await montarProduto(t1.id);
      const queijo = await montarInsumo(t1.id, "Queijo");

      await salvarFicha(
        {
          params: { tenantSlug: t1.slug, productId: String(produto.id) },
          body: { itens: [{ insumoId: queijo.id, quantidade: "200" }] },
        } as any,
        mockRes()
      );

      const req: any = {
        params: { tenantSlug: t1.slug, productId: String(produto.id) },
      };
      const res = mockRes();
      await obterFicha(req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.rendimento).toBe("1");
      expect(res.body.itens).toEqual([
        { insumoId: queijo.id, nome: "Queijo", unidadeBase: "g", quantidade: "200" },
      ]);
    });
  });

  describe("salvarFichaDeInsumo (ficha de insumo produzido)", () => {
    it("DÍVIDA 1 — recusa insumo consumido de outro tenant com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const t2 = await montarTenant("test-ficha-t2");
      const massa = await montarInsumo(t1.id, "Massa");
      const farinhaDeOutroTenant = await montarInsumo(t2.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: farinhaDeOutroTenant.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Insumo inexistente ou de outro tenant.");

      const ficha = await prismaTest.fichaTecnica.findFirst({
        where: { insumoId: massa.id },
      });
      expect(ficha).toBeNull();
    });

    it("DÍVIDA 1 — recusa quando o próprio insumo alvo é de outro tenant", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const t2 = await montarTenant("test-ficha-t2");
      const massaDeOutroTenant = await montarInsumo(t2.id, "Massa");
      const farinha = await montarInsumo(t1.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massaDeOutroTenant.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: farinha.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("Insumo inexistente ou de outro tenant.");
    });

    it("DÍVIDA 2 — grava insumoId preenchido com productId nulo", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");
      const farinha = await montarInsumo(t1.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: farinha.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(200);
      const ficha = await prismaTest.fichaTecnica.findFirstOrThrow({
        where: { insumoId: massa.id },
      });
      expect(ficha.insumoId).toBe(massa.id);
      expect(ficha.productId).toBeNull();
      expect(ficha.rendimento.toString()).toBe("10");
    });

    it("recusa autorreferência direta (massa consumindo massa) com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "10",
          itens: [{ insumoId: massa.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe(
        "Ficha criaria dependência circular entre insumos."
      );
    });

    it("recusa ciclo indireto formado via ficha já cadastrada", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");
      const preMassa = await montarInsumo(t1.id, "Pre-massa");

      // pre-massa já consome massa
      const res1 = mockRes();
      await salvarFichaDeInsumo(
        {
          params: { tenantSlug: t1.slug, insumoId: String(preMassa.id) },
          body: { rendimento: "5", itens: [{ insumoId: massa.id, quantidade: "300" }] },
        } as any,
        res1
      );
      expect(res1.statusCode).toBe(200);

      // agora massa tentaria consumir pre-massa: ciclo
      const res2 = mockRes();
      await salvarFichaDeInsumo(
        {
          params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
          body: { rendimento: "10", itens: [{ insumoId: preMassa.id, quantidade: "500" }] },
        } as any,
        res2
      );

      expect(res2.statusCode).toBe(400);
      expect(res2.body.error).toBe(
        "Ficha criaria dependência circular entre insumos."
      );
    });

    it("recusa rendimento <= 0 com 400", async () => {
      const t1 = await montarTenant("test-ficha-t1");
      const massa = await montarInsumo(t1.id, "Massa");
      const farinha = await montarInsumo(t1.id, "Farinha");

      const req: any = {
        params: { tenantSlug: t1.slug, insumoId: String(massa.id) },
        body: {
          rendimento: "0",
          itens: [{ insumoId: farinha.id, quantidade: "500" }],
        },
      };
      const res = mockRes();
      await salvarFichaDeInsumo(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe("rendimento deve ser maior que zero.");
    });
  });
});
