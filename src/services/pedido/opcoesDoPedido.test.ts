import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { prismaTest } from "../../test/db";
import { prisma } from "../../lib/prisma";
import { opcoesPorLinha, TAMANHO_DO_LOTE } from "./opcoesDoPedido";

/**
 * `IN (...)` com um parametro por id estoura o limite de parametros do
 * Postgres (65535 no protocolo; medido: 30000 passa, 40000 lanca). A listagem
 * do painel nao tem limite de linhas, entao uma loja grande derrubaria a
 * tela com 500. A leitura fatia em lotes de 5000 e junta no mesmo Map.
 */
describe("opcoesPorLinha em lotes", () => {
  afterEach(() => vi.restoreAllMocks());

  // 4 linhas reais, CADA UMA com 2 opcoes: com 2 por linha, uma leitura em
  // dobro (lotes sobrepostos) vira 4 e e vista; com 1 passaria batido.
  let reais: number[] = [];
  beforeAll(async () => {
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
    const queijo = await prod("Queijo", true);
    const grupo = await prismaTest.complements.create({
      data: { id_tenant: tenant.id, nome: "G", titulo: "G", min_escolha: 0, max_escolha: 9 },
    });
    const opMolho = await prismaTest.complement.create({
      data: { complementsId: grupo.id, productId: molho.id },
    });
    const opQueijo = await prismaTest.complement.create({
      data: { complementsId: grupo.id, productId: queijo.id },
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
    reais = [];
    for (const n of [1, 2, 3, 4]) {
      const linha = await prismaTest.order_Product.create({
        data: {
          id_order: ordem.id, id_produto: lanche.id, nome_produto: "X",
          preco_produto: 5, quantidade: 1,
        },
      });
      // Molho n, Queijo n+10: a linha e a quantidade se reconhecem.
      for (const [op, q] of [[opMolho.id, n], [opQueijo.id, n + 10]]) {
        await prismaTest.$executeRawUnsafe(
          `INSERT INTO "Order_Product_Complement"
             ("id_order_product","id_complement","quantidade","preco_unitario")
           VALUES ($1,$2,$3,1)`,
          linha.id, op, q
        );
      }
      reais.push(linha.id);
    }
  });

  /** `total` ids; as linhas reais nas posicoes dadas, o resto ids inexistentes. */
  const montarIds = (total: number, posicoes: number[]) => {
    const ids = Array.from({ length: total }, (_, i) => 1_000_000_000 + i);
    posicoes.forEach((pos, k) => (ids[pos] = reais[k]));
    return ids;
  };

  /** Cada linha real voltou UMA vez (2 opcoes, nem 1 nem 4), na linha certa. */
  const conferir = (mapa: Map<number, any[]>, quantas: number) => {
    expect([...mapa.keys()].sort((a, b) => a - b)).toEqual(
      reais.slice(0, quantas).sort((a, b) => a - b)
    );
    reais.slice(0, quantas).forEach((id, k) => {
      const lista = mapa.get(id)!;
      expect(lista).toHaveLength(2);
      expect(lista.map((o) => o.quantidade).sort((a, b) => a - b)).toEqual([k + 1, k + 11]);
    });
  };

  it("45003 ids, linhas reais nas fronteiras 4999, 5000, 9999 e 10000", async () => {
    const ids = montarIds(45_003, [4999, 5000, 9999, 10_000]);
    const espiao = vi.spyOn(prisma, "$queryRaw");

    const mapa = await opcoesPorLinha(ids);

    expect(espiao).toHaveBeenCalledTimes(Math.ceil(45_003 / TAMANHO_DO_LOTE));
    conferir(mapa, 4);
  }, 60000);

  it.each([
    [1, [0]],
    [TAMANHO_DO_LOTE, [TAMANHO_DO_LOTE - 1]],
    [TAMANHO_DO_LOTE + 1, [TAMANHO_DO_LOTE]],
    [TAMANHO_DO_LOTE + 1, [TAMANHO_DO_LOTE - 1, TAMANHO_DO_LOTE]],
  ])("%i ids com a(s) real(is) em %j: uma consulta por lote, nenhuma linha perdida ou repetida", async (total, posicoes) => {
    const espiao = vi.spyOn(prisma, "$queryRaw");

    const mapa = await opcoesPorLinha(montarIds(total, posicoes));

    expect(espiao).toHaveBeenCalledTimes(Math.ceil(total / TAMANHO_DO_LOTE));
    conferir(mapa, posicoes.length);
  });

  it("lista vazia nao consulta", async () => {
    const espiao = vi.spyOn(prisma, "$queryRaw");
    expect((await opcoesPorLinha([])).size).toBe(0);
    expect(espiao).not.toHaveBeenCalled();
  });
});
