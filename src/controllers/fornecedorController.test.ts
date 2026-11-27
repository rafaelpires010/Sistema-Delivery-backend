import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest, limparEstoque } from "../test/db";
import {
  listarFornecedores,
  criarFornecedor,
  atualizarFornecedor,
  excluirFornecedor,
} from "./fornecedorController";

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

const CORPO_MINIMO = {
  nome: "Distribuidora Alfa",
  pessoaContato: "Joao Silva",
  email: "contato@alfa.com",
  telefone: "+55 11 99999-9999",
  tipo: "Distribuidor",
};

describe("fornecedorController", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  describe("criarFornecedor", () => {
    it("cria com o corpo minimo e devolve forma curada", async () => {
      const tenant = await montarTenant("test-forn-t1");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: CORPO_MINIMO,
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(201);
      expect(res.body.nome).toBe("Distribuidora Alfa");
      expect(res.body.status).toBe("ATIVO");
      expect(res.body.insumosCount).toBe(0);
      // Curada: nada de tenantId nem timestamps
      expect(res.body.tenantId).toBeUndefined();
      expect(res.body.created_at).toBeUndefined();
      expect(res.body.updated_at).toBeUndefined();
    });

    it("recusa 400 sem nome", async () => {
      const tenant = await montarTenant("test-forn-t2");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "   " },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("recusa 400 com tipo fora da lista", async () => {
      const tenant = await montarTenant("test-forn-t3");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, tipo: "Inventado" },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("recusa 400 com e-mail malformado", async () => {
      const tenant = await montarTenant("test-forn-t4");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, email: "nao-e-email" },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("recusa 400 com fornecedorDesde invalido", async () => {
      const tenant = await montarTenant("test-forn-t5");
      const req: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, fornecedorDesde: "nao-e-data" },
      };
      const res = mockRes();

      await criarFornecedor(req, res);

      expect(res.statusCode).toBe(400);
    });

    it("normaliza uf para maiusculas e recusa uf com 3 letras", async () => {
      const tenant = await montarTenant("test-forn-t6");
      const ok: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, uf: "pe" },
      };
      const resOk = mockRes();
      await criarFornecedor(ok, resOk);
      expect(resOk.statusCode).toBe(201);
      expect(resOk.body.uf).toBe("PE");

      const ruim: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "Outro", uf: "PER" },
      };
      const resRuim = mockRes();
      await criarFornecedor(ruim, resRuim);
      expect(resRuim.statusCode).toBe(400);
    });

    it("CNPJ e codigo em branco viram null e nao colidem", async () => {
      const tenant = await montarTenant("test-forn-t7");
      const um: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "Um", cnpj: "", codigo: "   " },
      };
      const resUm = mockRes();
      await criarFornecedor(um, resUm);
      expect(resUm.statusCode).toBe(201);
      expect(resUm.body.cnpj).toBeNull();
      expect(resUm.body.codigo).toBeNull();

      const dois: any = {
        params: { tenantSlug: tenant.slug },
        body: { ...CORPO_MINIMO, nome: "Dois", cnpj: "", codigo: "" },
      };
      const resDois = mockRes();
      await criarFornecedor(dois, resDois);
      expect(resDois.statusCode).toBe(201);
    });

    it("recusa 409 nome repetido no mesmo tenant", async () => {
      const tenant = await montarTenant("test-forn-t8");
      const primeiro: any = {
        params: { tenantSlug: tenant.slug },
        body: CORPO_MINIMO,
      };
      await criarFornecedor(primeiro, mockRes());

      const repetido: any = {
        params: { tenantSlug: tenant.slug },
        body: CORPO_MINIMO,
      };
      const res = mockRes();
      await criarFornecedor(repetido, res);

      expect(res.statusCode).toBe(409);
      expect(res.body.error).toContain("nome");
    });
  });

  describe("listarFornecedores", () => {
    it("lista so os do tenant, com insumosCount", async () => {
      const t1 = await montarTenant("test-forn-t9");
      const t2 = await montarTenant("test-forn-t10");

      const req1: any = { params: { tenantSlug: t1.slug }, body: CORPO_MINIMO };
      const res1 = mockRes();
      await criarFornecedor(req1, res1);
      const idDoT1 = res1.body.id;

      await criarFornecedor(
        {
          params: { tenantSlug: t2.slug },
          body: { ...CORPO_MINIMO, nome: "De outro" },
        } as any,
        mockRes()
      );

      await prismaTest.insumo.create({
        data: {
          tenantId: t1.id,
          nome: "Queijo",
          unidadeBase: "g",
          fornecedorPadraoId: idDoT1,
        },
      });

      const res = mockRes();
      await listarFornecedores({ params: { tenantSlug: t1.slug } } as any, res);

      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe(idDoT1);
      expect(res.body[0].insumosCount).toBe(1);
    });

    it("devolve 404 para tenant inexistente", async () => {
      const res = mockRes();
      await listarFornecedores(
        { params: { tenantSlug: "nao-existe" } } as any,
        res
      );
      expect(res.statusCode).toBe(404);
    });
  });

  describe("atualizarFornecedor", () => {
    it("atualiza status e mantem os campos nao enviados", async () => {
      const tenant = await montarTenant("test-forn-t11");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );
      const id = resCriar.body.id;

      const res = mockRes();
      await atualizarFornecedor(
        {
          params: { tenantSlug: tenant.slug, id: String(id) },
          body: { status: "INATIVO" },
        } as any,
        res
      );

      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe("INATIVO");
      expect(res.body.nome).toBe("Distribuidora Alfa");
      expect(res.body.email).toBe("contato@alfa.com");
    });

    it("devolve 400 para id malformado", async () => {
      const tenant = await montarTenant("test-forn-t12");
      const res = mockRes();
      await atualizarFornecedor(
        {
          params: { tenantSlug: tenant.slug, id: "abc" },
          body: { status: "ATIVO" },
        } as any,
        res
      );
      expect(res.statusCode).toBe(400);
    });

    it("devolve 404 para fornecedor de outro tenant", async () => {
      const t1 = await montarTenant("test-forn-t13");
      const t2 = await montarTenant("test-forn-t14");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: t1.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );

      const res = mockRes();
      await atualizarFornecedor(
        {
          params: { tenantSlug: t2.slug, id: String(resCriar.body.id) },
          body: { status: "INATIVO" },
        } as any,
        res
      );
      expect(res.statusCode).toBe(404);
    });
  });

  describe("excluirFornecedor", () => {
    it("exclui fornecedor sem lote e devolve ok", async () => {
      const tenant = await montarTenant("test-forn-t15");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );
      const id = resCriar.body.id;

      const res = mockRes();
      await excluirFornecedor(
        { params: { tenantSlug: tenant.slug, id: String(id) } } as any,
        res
      );

      expect(res.statusCode).toBe(200);
      expect(res.body.ok).toBe(true);
      const sobrou = await prismaTest.fornecedor.findUnique({ where: { id } });
      expect(sobrou).toBeNull();
    });

    it("recusa 409 fornecedor com lote e preserva o vinculo", async () => {
      const tenant = await montarTenant("test-forn-t16");
      const resCriar = mockRes();
      await criarFornecedor(
        { params: { tenantSlug: tenant.slug }, body: CORPO_MINIMO } as any,
        resCriar
      );
      const id = resCriar.body.id;

      const insumo = await prismaTest.insumo.create({
        data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
      });
      await prismaTest.stockLote.create({
        data: {
          tenantId: tenant.id,
          insumoId: insumo.id,
          quantidade: 10,
          quantidadeInicial: 10,
          custoUnitario: 1,
          fornecedorId: id,
        },
      });

      const res = mockRes();
      await excluirFornecedor(
        { params: { tenantSlug: tenant.slug, id: String(id) } } as any,
        res
      );

      expect(res.statusCode).toBe(409);
      expect(res.body.lotesCount).toBe(1);
      const sobrou = await prismaTest.fornecedor.findUnique({ where: { id } });
      expect(sobrou).not.toBeNull();
      const lote = await prismaTest.stockLote.findFirst({
        where: { insumoId: insumo.id },
      });
      expect(lote?.fornecedorId).toBe(id);
    });
  });
});
