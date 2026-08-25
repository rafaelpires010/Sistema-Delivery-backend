import { describe, it, expect, beforeEach } from "vitest";
import { Prisma, TipoMovimento } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { reconciliar } from "./reconciliacao";

const D = (n: string | number) => new Prisma.Decimal(n);

/** PRNG determinístico — teste que falha precisa falhar de novo igual. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

describe("invariante SUM(razão) == saldo", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("sobrevive a 300 movimentos aleatórios de todos os tipos", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });

    const insumos = await Promise.all(
      ["Queijo", "Farinha", "Caixa", "Molho"].map((nome) =>
        prismaTest.insumo.create({
          data: { tenantId: tenant.id, nome, unidadeBase: "g" },
        })
      )
    );

    const tipos: TipoMovimento[] = [
      "ENTRADA_COMPRA", "SAIDA_VENDA", "PERDA",
      "AJUSTE_INVENTARIO", "PRODUCAO_CONSUMO", "PRODUCAO_ENTRADA",
    ];
    const rand = rng(42);

    for (let i = 0; i < 300; i++) {
      const insumo = insumos[Math.floor(rand() * insumos.length)];
      const tipo = tipos[Math.floor(rand() * tipos.length)];
      const magnitude = D((rand() * 1000).toFixed(3));
      const ehEntrada =
        tipo === "ENTRADA_COMPRA" || tipo === "PRODUCAO_ENTRADA" ||
        (tipo === "AJUSTE_INVENTARIO" && rand() > 0.5);

      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: insumo.id,
          quantidade: ehEntrada ? magnitude : magnitude.negated(),
          tipo,
          custoUnitario: D((rand() * 0.1).toFixed(6)),
        }], { tenantId: tenant.id, motivo: "teste" })
      );
    }

    const divergencias = await reconciliar(tenant.id);
    expect(divergencias).toEqual([]);
  });

  it("detecta divergência quando o saldo é corrompido por fora", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    const insumo = await prismaTest.insumo.create({
      data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
    });

    await prismaTest.$transaction((tx) =>
      aplicarMovimentos(tx,
        [{ insumoId: insumo.id, quantidade: D(1000),
           tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05") }],
        { tenantId: tenant.id }));

    // Corrompe o saldo direto na tabela — simula o bug que a
    // reconciliação existe para pegar. Stock NÃO tem trigger; só o razão.
    await prismaTest.stock.update({
      where: { insumoId: insumo.id },
      data: { quantidade: D(999) },
    });

    const divergencias = await reconciliar(tenant.id);
    expect(divergencias).toHaveLength(1);
    expect(divergencias[0].saldo).toBe("999");
    expect(divergencias[0].razao).toBe("1000");
  });
});
