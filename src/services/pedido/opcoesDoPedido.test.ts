import { describe, it, expect, vi, afterEach } from "vitest";
import { prismaTest } from "../../test/db";
import { prisma } from "../../lib/prisma";
import { opcoesPorLinha } from "./opcoesDoPedido";

/**
 * `IN (...)` com um parametro por id estoura o limite de parametros do
 * Postgres (65535 no protocolo; medido: 30000 passa, 40000 lanca). A listagem
 * do painel nao tem limite de linhas, entao uma loja grande derrubaria a
 * tela com 500. A leitura fatia em lotes de 5000 e junta no mesmo Map.
 */
describe("opcoesPorLinha em lotes", () => {
  afterEach(() => vi.restoreAllMocks());

  it("45003 ids: todas as linhas reais voltam, uma consulta por lote de 5000", async () => {
    const tenant = await prismaTest.tenant.create({
      data: { slug: `lote-${Date.now()}`, nome: "T", main_color: "#000", OnClose: false },
    });
    const cat = await prismaTest.category.create({ data: { id_tenant: tenant.id, nome: "C" } });
    const prod = (nome: string, isComplement = false) =>
      prismaTest.product.create({
        data: { id_tenant: tenant.id, id_category: cat.id, nome, preco: 5, isComplement },
      });
    const lanche = await prod("X");
    const molho = await prod("Molho", true);
    const grupo = await prismaTest.complements.create({
      data: { id_tenant: tenant.id, nome: "G", titulo: "G", min_escolha: 0, max_escolha: 9 },
    });
    const opcao = await prismaTest.complement.create({
      data: { complementsId: grupo.id, productId: molho.id },
    });
    const forma = await prismaTest.formasPagamento.create({
      data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
    });
    const ordem = await prismaTest.order.create({
      data: {
        id_tenant: tenant.id, formaPagamentoId: forma.id, troco: 0, shippingPrice: 0,
        preco: 1, subtotal: 1, status: "pending", origem: "DELIVERY", tempo_estimado: 30,
      },
    });
    const reais: number[] = [];
    for (const quantidade of [1, 2, 3]) {
      const linha = await prismaTest.order_Product.create({
        data: {
          id_order: ordem.id, id_produto: lanche.id, nome_produto: "X",
          preco_produto: 5, quantidade: 1,
        },
      });
      await prismaTest.$executeRawUnsafe(
        `INSERT INTO "Order_Product_Complement"
           ("id_order_product","id_complement","quantidade","preco_unitario")
         VALUES ($1,$2,$3,1)`,
        linha.id, opcao.id, quantidade
      );
      reais.push(linha.id);
    }

    // Uma real em cada ponta e uma no meio: lotes diferentes.
    const falsos = (de: number, n: number) =>
      Array.from({ length: n }, (_, i) => 1_000_000_000 + de + i);
    const ids = [reais[0], ...falsos(0, 22_500), reais[1], ...falsos(22_500, 22_500), reais[2]];
    expect(ids).toHaveLength(45_003);

    const espiao = vi.spyOn(prisma, "$queryRaw");
    const mapa = await opcoesPorLinha(ids);

    expect(espiao).toHaveBeenCalledTimes(10); // ceil(45003 / 5000)
    expect([...mapa.keys()].sort((a, b) => a - b)).toEqual([...reais].sort((a, b) => a - b));
    expect(reais.map((id) => mapa.get(id)![0].quantidade)).toEqual([1, 2, 3]);
  }, 60000);

  it("lista vazia nao consulta", async () => {
    const espiao = vi.spyOn(prisma, "$queryRaw");
    expect((await opcoesPorLinha([])).size).toBe(0);
    expect(espiao).not.toHaveBeenCalled();
  });
});
