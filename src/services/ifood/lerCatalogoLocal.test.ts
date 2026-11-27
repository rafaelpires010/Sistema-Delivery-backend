import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../../test/db";
import { lerCatalogoLocal } from "./lerCatalogoLocal";

let tenantId: number;

beforeEach(async () => {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "Complement", "Complements", "Product", "Category", "Tenant" RESTART IDENTITY CASCADE`
  );
  const t = await prismaTest.tenant.create({
    data: { slug: "loja", nome: "Loja", main_color: "#000", OnClose: false },
  });
  tenantId = t.id;
});

async function categoria(nome: string, ativo = true) {
  return prismaTest.category.create({ data: { nome, ativo, id_tenant: tenantId } });
}

async function produto(nome: string, categoryId: number, over: any = {}) {
  return prismaTest.product.create({
    data: { nome, preco: 10, id_tenant: tenantId, id_category: categoryId, ...over },
  });
}

describe("lerCatalogoLocal", () => {
  it("traz as categorias do tenant com seus produtos", async () => {
    const c = await categoria("Lanches");
    await produto("X-Salada", c.id);

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat).toHaveLength(1);
    expect(cat[0].nome).toBe("Lanches");
    expect(cat[0].produtos.map((p) => p.nome)).toEqual(["X-Salada"]);
  });

  it("nao traz produto que serve de complemento como item de cardapio", async () => {
    // Complemento e Product com isComplement=true: existe para ser opcao
    // dentro de um grupo, nao para aparecer sozinho no cardapio. Enviar como
    // item faria "Bacon" virar um prato na vitrine da loja.
    const c = await categoria("Lanches");
    await produto("X-Salada", c.id);
    await produto("Bacon", c.id, { isComplement: true });

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat[0].produtos.map((p) => p.nome)).toEqual(["X-Salada"]);
  });

  it("traz categoria inativa tambem", async () => {
    // Precisa ir para o iFood como UNAVAILABLE. Omitir do envio nao desativa
    // nada la: so deixa de atualizar uma categoria que continua visivel.
    await categoria("Sazonais", false);

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat).toHaveLength(1);
    expect(cat[0].ativo).toBe(false);
  });

  it("nao traz catalogo de outro tenant", async () => {
    const outro = await prismaTest.tenant.create({
      data: { slug: "outra", nome: "Outra", main_color: "#000", OnClose: false },
    });
    await prismaTest.category.create({ data: { nome: "Alheia", id_tenant: outro.id } });
    await categoria("Minha");

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat.map((c) => c.nome)).toEqual(["Minha"]);
  });

  it("produto sem estoque vai como indisponivel, mesmo estando ativo", async () => {
    // O campo `ativo` deste catalogo e a disponibilidade EFETIVA: combina a
    // intencao do lojista (Product.ativo) com o que o estoque permite
    // (Product.disponivel). O iFood so entende um status por item, entao a
    // combinacao acontece aqui, na leitura.
    const c = await categoria("Lanches");
    await produto("Pizza", c.id, { ativo: true, disponivel: false });

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat[0].produtos[0].ativo).toBe(false);
  });

  it("produto ativo e com estoque vai como disponivel", async () => {
    const c = await categoria("Lanches");
    await produto("Pizza", c.id, { ativo: true, disponivel: true });

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat[0].produtos[0].ativo).toBe(true);
  });

  it("produto desligado pelo lojista continua desligado mesmo com estoque", async () => {
    const c = await categoria("Lanches");
    await produto("Pizza", c.id, { ativo: false, disponivel: true });

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat[0].produtos[0].ativo).toBe(false);
  });

  it("opcao cujo produto esta sem estoque vai como indisponivel", async () => {
    // Mesma regra do item principal, aplicada a opcao: o bacon pode estar
    // ligado no painel, mas sem estoque ele nao sai da cozinha.
    const c = await categoria("Lanches");
    const p = await produto("X-Salada", c.id);
    const bacon = await produto("Bacon", c.id, { isComplement: true, ativo: true, disponivel: false });
    const grupo = await prismaTest.complements.create({
      data: { nome: "Adicionais", id_tenant: tenantId, products: { connect: { id: p.id } } },
    });
    await prismaTest.complement.create({
      data: { complementsId: grupo.id, productId: bacon.id },
    });

    const cat = await lerCatalogoLocal(prismaTest, tenantId);

    expect(cat[0].produtos[0].grupos[0].items[0].produto.ativo).toBe(false);
  });
});
