import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest } from "../../test/db";
import { aplicarMovimentos } from "../estoque/aplicarMovimentos";
import { ingerirPedido } from "./ingerirPedido";
import { mapearPedido } from "./mapearPedido";
import pedidoReal from "./__fixtures__/pedidoPlaced.json";

const D = (n: string | number) => new Prisma.Decimal(n);

let tenantId: number;
let formaPagamentoId: number;
let insumoId: number;
let produtoId: number;

/** Produto com ficha técnica que consome 100g de queijo por unidade. */
beforeEach(async () => {
  await prismaTest.$executeRawUnsafe(
    `TRUNCATE TABLE "StockMovement", "StockLote", "Stock", "FichaTecnicaItem", "FichaTecnica", "Insumo", "Fornecedor", "Order_Product", "OrderAddress", "Order_User", "Order_Status", "Order", "Product", "Category", "formasPagamento", "Tenant" RESTART IDENTITY CASCADE`
  );
  const t = await prismaTest.tenant.create({
    data: { slug: "loja", nome: "Loja", main_color: "#000", OnClose: false },
  });
  tenantId = t.id;
  formaPagamentoId = (
    await prismaTest.formasPagamento.create({
      data: { nome: "Credito", tipo: "cartao", tenantId },
    })
  ).id;
  insumoId = (
    await prismaTest.insumo.create({
      data: { tenantId, nome: "Queijo", unidadeBase: "g" },
    })
  ).id;
  const cat = await prismaTest.category.create({
    data: { nome: "Lanches", id_tenant: tenantId },
  });
  produtoId = (
    await prismaTest.product.create({
      data: { nome: "X-Salada", preco: 10, id_tenant: tenantId, id_category: cat.id },
    })
  ).id;
  await prismaTest.fichaTecnica.create({
    data: {
      tenantId, productId: produtoId,
      itens: { create: { insumoId, quantidade: D(100) } },
    },
  });
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(
      tx,
      [{ insumoId, quantidade: D(1000), tipo: "ENTRADA_COMPRA", custoUnitario: D("0.02") }],
      { tenantId }
    )
  );
});

async function saldo() {
  const s = await prismaTest.stock.findFirst({ where: { insumoId } });
  return s?.quantidade.toString();
}

/** O item de externalCode 8352 do pedido real passa a apontar para o nosso produto. */
const comProdutoLocal = () =>
  mapearPedido(pedidoReal as any, (ext) => (ext === "8352" ? produtoId : null));

describe("ingerirPedido e o estoque", () => {
  it("pedido REAL baixa o estoque dos itens que casam com produto local", async () => {
    // Pedido do iFood consome insumo na cozinha igual a pedido do canal
    // proprio. Nao baixar deixa o estoque do lojista mentindo.
    const mapeado = comProdutoLocal();
    mapeado.order.isTest = false;

    await ingerirPedido(prismaTest, {
      tenantId, formaPagamentoId,
      ifoodOrderId: "pedido-real-1", mapeado,
    });

    expect(await saldo()).toBe("900");
  });

  it("pedido de TESTE nao baixa estoque", async () => {
    // O pedido gerado pelo Portal tem itens de verdade. Baixar por ele faria a
    // contagem divergir do fisico durante toda a homologacao.
    const mapeado = comProdutoLocal();
    mapeado.order.isTest = true;

    await ingerirPedido(prismaTest, {
      tenantId, formaPagamentoId,
      ifoodOrderId: "pedido-teste-1", mapeado,
    });

    expect(await saldo()).toBe("1000");
  });

  it("item sem produto local nao impede a baixa dos demais", async () => {
    // O pedido real tem dois itens; so um casa. O outro nao tem ficha tecnica
    // possivel, e nao pode fazer o pedido inteiro falhar.
    const mapeado = comProdutoLocal();
    mapeado.order.isTest = false;

    const r = await ingerirPedido(prismaTest, {
      tenantId, formaPagamentoId,
      ifoodOrderId: "pedido-misto-1", mapeado,
    });

    expect(r.criado).toBe(true);
    expect(await saldo()).toBe("900");
  });

  it("pedido que esgota o insumo deixa o produto indisponivel", async () => {
    // O saldo comeca em 1000 e a ficha pede 100 por unidade. Depois de uma
    // venda sobram 900 — ainda da. Uma saida grande antes derruba para 50, e
    // ai o pedido esgota de vez.
    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx, [{ insumoId, quantidade: D(-850), tipo: "SAIDA_VENDA" }], { tenantId })
    );

    const mapeado = comProdutoLocal();
    mapeado.order.isTest = false;

    await ingerirPedido(prismaTest, {
      tenantId, formaPagamentoId,
      ifoodOrderId: "pedido-esgota-1", mapeado,
    });

    expect(await saldo()).toBe("50");
    const p = await prismaTest.product.findUnique({ where: { id: produtoId } });
    expect(p!.disponivel).toBe(false);
    // A intencao do lojista nao foi tocada.
    expect(p!.ativo).toBe(true);
  });
});
