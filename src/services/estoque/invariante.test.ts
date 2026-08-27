import { describe, it, expect, beforeEach } from "vitest";
import { Prisma, TipoMovimento } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { aplicarMovimentos } from "./aplicarMovimentos";
import { reconciliar } from "./reconciliacao";

const D = (n: string | number) => new Prisma.Decimal(n);

/** PRNG determinístico — teste que falha precisa falhar de novo igual. */
function rng(seed: number) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

async function cenarioComEstoque() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: "test-estoque" }, update: {},
    create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
  });
  const insumo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });
  await prismaTest.$transaction((tx) =>
    aplicarMovimentos(tx, [{
      insumoId: insumo.id, quantidade: D(1000),
      tipo: "ENTRADA_COMPRA", custoUnitario: D("0.05"),
      validade: new Date("2026-12-01"),
    }], { tenantId: tenant.id }));
  const lote = await prismaTest.stockLote.findFirstOrThrow({
    where: { insumoId: insumo.id, semOrigem: false },
  });
  return { tenantId: tenant.id, insumoId: insumo.id, loteId: lote.id };
}

describe("as tres invariantes", () => {
  beforeEach(async () => { await limparEstoque(); });

  it("sobrevive a 300 movimentos aleatorios de todos os tipos", async () => {
    const tenant = await prismaTest.tenant.upsert({
      where: { slug: "test-estoque" }, update: {},
      create: { slug: "test-estoque", nome: "T", main_color: "#000", OnClose: false },
    });
    const insumos = await Promise.all(
      ["Queijo", "Farinha", "Caixa", "Molho"].map((nome) =>
        prismaTest.insumo.create({
          data: { tenantId: tenant.id, nome, unidadeBase: "g" },
        })));

    const tipos: TipoMovimento[] = [
      "ENTRADA_COMPRA", "SAIDA_VENDA", "PERDA",
      "AJUSTE_INVENTARIO", "PRODUCAO_CONSUMO", "PRODUCAO_ENTRADA",
    ];
    const rand = rng(42);

    for (let i = 0; i < 300; i++) {
      const insumo = insumos[Math.floor(rand() * insumos.length)];
      const tipo = tipos[Math.floor(rand() * tipos.length)];
      const magnitude = D((rand() * 500).toFixed(3));
      const ehEntrada =
        tipo === "ENTRADA_COMPRA" || tipo === "PRODUCAO_ENTRADA" ||
        (tipo === "AJUSTE_INVENTARIO" && rand() > 0.5);

      await prismaTest.$transaction((tx) =>
        aplicarMovimentos(tx, [{
          insumoId: insumo.id,
          quantidade: ehEntrada ? magnitude : magnitude.negated(),
          tipo,
          custoUnitario: D((rand() * 0.1).toFixed(6)),
          validade: rand() > 0.5 ? new Date(2026, 11, 1 + Math.floor(rand() * 28)) : null,
        }], { tenantId: tenant.id, motivo: "teste" }), { timeout: 15000 });
    }

    expect(await reconciliar(tenant.id)).toEqual([]);
  });

  it("detecta lote cuja quantidade nao bate com quantidadeInicial + movimentos", async () => {
    const { tenantId, loteId } = await cenarioComEstoque();
    // StockLote nao tem trigger — so o razao e imutavel.
    await prismaTest.stockLote.update({
      where: { id: loteId }, data: { quantidade: D(999) },
    });
    const divs = await reconciliar(tenantId);
    const lote = divs.find((d) => d.nivel === "LOTE");
    expect(lote).toBeDefined();
    expect(lote!.loteId).toBe(loteId);
    expect(lote!.saldo).toBe("999");
    expect(lote!.razao).toBe("1000");
  });

  it("detecta Stock que nao bate com a soma dos lotes", async () => {
    const { tenantId, insumoId } = await cenarioComEstoque();
    await prismaTest.stock.update({
      where: { insumoId }, data: { quantidade: D(777) },
    });
    const divs = await reconciliar(tenantId);
    const insumo = divs.find((d) => d.nivel === "INSUMO" && d.insumoId === insumoId);
    expect(insumo).toBeDefined();
    // Checar os VALORES, nao so o nivel: uma query com GROUP BY errado
    // ainda emitiria uma linha INSUMO para este insumo, com razao errada.
    expect(insumo!.saldo).toBe("777");  // o que o Stock diz
    expect(insumo!.razao).toBe("1000"); // o que a soma dos lotes diz
  });

  it("detecta LOTE APAGADO — a cegueira que o FULL OUTER JOIN corrige", async () => {
    const { tenantId, loteId } = await cenarioComEstoque();
    // Os movimentos apontam para este lote e sao imutaveis; apagar o lote
    // exige soltar a FK primeiro. Uma query que partisse de FROM "StockLote"
    // reportaria integro, porque a linha sumiu do lado de onde ela parte.
    await prismaTest.$executeRawUnsafe(
      `UPDATE "StockMovement" SET "loteId" = NULL WHERE "loteId" = ${loteId}`
    ).catch(() => { /* o trigger recusa: seguimos pelo caminho abaixo */ });
    await prismaTest.$executeRawUnsafe(
      `ALTER TABLE "StockMovement" DROP CONSTRAINT IF EXISTS "StockMovement_loteId_fkey"`
    );
    await prismaTest.$executeRawUnsafe(`DELETE FROM "StockLote" WHERE id = ${loteId}`);

    const divs = await reconciliar(tenantId);
    expect(divs.some((d) => d.nivel === "LOTE" || d.nivel === "INSUMO")).toBe(true);

    // Restaura a FK para nao contaminar os testes seguintes. NOT VALID:
    // as linhas orfas que este teste deixou para tras (loteId apontando
    // para o lote apagado) nao podem ser corrigidas nem removidas — o
    // trigger append-only bloqueia UPDATE e DELETE em StockMovement, de
    // proposito (docstring da trigger). Sem NOT VALID, o ADD CONSTRAINT
    // validaria essas linhas existentes e falharia com 23503. NOT VALID
    // so isenta o dado ja existente da checagem; toda linha nova volta a
    // ser validada normalmente.
    await prismaTest.$executeRawUnsafe(
      `ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_loteId_fkey"
       FOREIGN KEY ("loteId") REFERENCES "StockLote"(id) ON DELETE SET NULL ON UPDATE CASCADE NOT VALID`
    );
  });

  it("detecta Stock APAGADO", async () => {
    const { tenantId, insumoId } = await cenarioComEstoque();
    await prismaTest.stock.delete({ where: { insumoId } });
    const divs = await reconciliar(tenantId);
    expect(divs.some((d) => d.nivel === "INSUMO" || d.nivel === "RAZAO")).toBe(true);
  });
});
