import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../../test/db";
import { sincronizarCatalogo, type TransporteCatalogo } from "./sincronizarCatalogo";
import { idIfood } from "./idIfood";

const MERCHANT = "c92287da-1eef-4629-89c7-ad954cad2ced";
let tenantId: number;

beforeEach(async () => {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "Complement", "Complements", "Product", "Category", "Tenant" RESTART IDENTITY CASCADE`
  );
  const t = await prismaTest.tenant.create({
    data: {
      slug: "loja", nome: "Loja", main_color: "#000", OnClose: false,
      ifoodMerchantId: MERCHANT,
    },
  });
  tenantId = t.id;
});

/** Transporte falso: registra o que foi enviado e finge ids do servidor. */
function transporte() {
  const chamadas = {
    categorias: [] as any[],
    itens: [] as any[],
    precos: [] as any[],
    status: [] as any[],
  };
  let seq = 0;
  const t: TransporteCatalogo = {
    criarCategoria: async (c) => {
      chamadas.categorias.push(c);
      return { id: `cat-uuid-${++seq}` };
    },
    enviarItem: async (p) => { chamadas.itens.push(p); },
    atualizarPrecoItem: async (id, valor) => { chamadas.precos.push({ id, valor }); },
    atualizarStatusItem: async (id, status) => { chamadas.status.push({ id, status }); },
  };
  return { t, chamadas };
}

async function catalogoSimples() {
  const c = await prismaTest.category.create({
    data: { nome: "Lanches", id_tenant: tenantId },
  });
  await prismaTest.product.create({
    data: { nome: "X-Salada", preco: 29.9, id_tenant: tenantId, id_category: c.id },
  });
  return c;
}

describe("sincronizarCatalogo", () => {
  it("cria a categoria que ainda nao existe no iFood e grava o id devolvido", async () => {
    // O id da categoria vem do servidor, nao e derivado como os demais. Sem
    // gravar, a proxima sincronizacao criaria a categoria de novo.
    await catalogoSimples();
    const { t, chamadas } = transporte();

    await sincronizarCatalogo(prismaTest, t, tenantId);

    expect(chamadas.categorias).toHaveLength(1);
    expect(chamadas.categorias[0].name).toBe("Lanches");

    const c = await prismaTest.category.findFirst({ where: { id_tenant: tenantId } });
    expect(c!.ifoodCategoryId).toBe("cat-uuid-1");
  });

  it("nao recria categoria que ja tem id do iFood", async () => {
    const c = await catalogoSimples();
    await prismaTest.category.update({
      where: { id: c.id }, data: { ifoodCategoryId: "ja-existe" },
    });
    const { t, chamadas } = transporte();

    await sincronizarCatalogo(prismaTest, t, tenantId);

    expect(chamadas.categorias).toHaveLength(0);
  });

  it("envia o payload completo do produto novo e grava os ids derivados", async () => {
    await catalogoSimples();
    const { t, chamadas } = transporte();

    await sincronizarCatalogo(prismaTest, t, tenantId);

    expect(chamadas.itens).toHaveLength(1);
    expect(chamadas.itens[0].item.externalCode).toBe("1");

    const p = await prismaTest.product.findFirst({ where: { id_tenant: tenantId } });
    expect(p!.ifoodItemId).toBe(idIfood(MERCHANT, "item", p!.id));
    expect(p!.ifoodProductId).toBe(idIfood(MERCHANT, "product", p!.id));
  });

  it("produto ja enviado antes nao repete o PUT: atualiza preco e status", async () => {
    // O PUT nao e idempotente para as opcoes — reenviar devolve 409 "already
    // exists". Para produto ja criado, a API oferece PATCH de preco e status.
    const c = await catalogoSimples();
    await prismaTest.category.update({ where: { id: c.id }, data: { ifoodCategoryId: "cat-x" } });
    const p = await prismaTest.product.findFirst({ where: { id_tenant: tenantId } });
    await prismaTest.product.update({
      where: { id: p!.id },
      data: { ifoodItemId: "item-x", ifoodProductId: "prod-x" },
    });
    const { t, chamadas } = transporte();

    await sincronizarCatalogo(prismaTest, t, tenantId);

    expect(chamadas.itens).toHaveLength(0);
    expect(chamadas.precos).toEqual([{ id: "item-x", valor: 29.9 }]);
    expect(chamadas.status).toEqual([{ id: "item-x", status: "AVAILABLE" }]);
  });

  it("recusa tenant sem merchant vinculado", async () => {
    await prismaTest.tenant.update({
      where: { id: tenantId }, data: { ifoodMerchantId: null },
    });
    const { t } = transporte();

    await expect(sincronizarCatalogo(prismaTest, t, tenantId)).rejects.toThrow(
      /merchant/i
    );
  });
});
