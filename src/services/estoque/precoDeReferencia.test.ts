import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../../test/db";
import { precoPorInsumo } from "./precoDeReferencia";

const SLUG = "test-preco-ref";

async function tenant() {
  return prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
}

const lote = (tenantId: number, insumoId: number, qtd: string, custo: string) =>
  prismaTest.stockLote.create({
    data: {
      tenantId,
      insumoId,
      quantidade: new Prisma.Decimal(qtd),
      custoUnitario: new Prisma.Decimal(custo),
      semOrigem: false,
    },
  });

describe("precoPorInsumo", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  /**
   * A razao de o campo existir: loja sem compra registrada tem custo medio
   * zero em tudo, e nenhuma tela consegue custear nada.
   */
  it("usa o custo informado quando nao ha lote nenhum", async () => {
    const t = await tenant();
    const i = await prismaTest.insumo.create({
      data: {
        tenantId: t.id, nome: "Patinho", unidadeBase: "g",
        custoInformado: new Prisma.Decimal("0.04"),
      },
    });

    const mapa = await precoPorInsumo(t.id);
    expect(mapa.get(i.id)?.valor.toString()).toBe("0.04");
    expect(mapa.get(i.id)?.origem).toBe("INFORMADO");
  });

  /** Fato ganha de estimativa: o que a loja pagou vence o palpite. */
  it("o custo medio dos lotes vence o informado", async () => {
    const t = await tenant();
    const i = await prismaTest.insumo.create({
      data: {
        tenantId: t.id, nome: "Costela", unidadeBase: "g",
        custoInformado: new Prisma.Decimal("0.02"),
      },
    });
    await lote(t.id, i.id, "1000", "0.05");

    const mapa = await precoPorInsumo(t.id);
    expect(mapa.get(i.id)?.valor.toString()).toBe("0.05");
    expect(mapa.get(i.id)?.origem).toBe("COMPRA");
  });

  /**
   * Sem informado e sem lote o insumo fica FORA do mapa. Entrar com zero
   * faria o produto parecer mais barato do que e — o erro que o calculo de
   * custo deste sistema existe para nao cometer.
   */
  it("insumo sem lote e sem informado nao entra no mapa", async () => {
    const t = await tenant();
    const i = await prismaTest.insumo.create({
      data: { tenantId: t.id, nome: "Sal", unidadeBase: "g" },
    });

    const mapa = await precoPorInsumo(t.id);
    expect(mapa.has(i.id)).toBe(false);
  });

  /** Lote sem nota nao e preco; trocar o palpite por ele seria perder dado. */
  it("lote com custo zero nao sobrescreve o informado", async () => {
    const t = await tenant();
    const i = await prismaTest.insumo.create({
      data: {
        tenantId: t.id, nome: "Cebola", unidadeBase: "g",
        custoInformado: new Prisma.Decimal("0.01"),
      },
    });
    await lote(t.id, i.id, "500", "0");

    const mapa = await precoPorInsumo(t.id);
    expect(mapa.get(i.id)?.valor.toString()).toBe("0.01");
    expect(mapa.get(i.id)?.origem).toBe("INFORMADO");
  });

  it("nao mistura insumos de outro tenant", async () => {
    const t = await tenant();
    const outro = await prismaTest.tenant.upsert({
      where: { slug: `${SLUG}-outro` }, update: {},
      create: { slug: `${SLUG}-outro`, nome: "O", main_color: "#000", OnClose: false },
    });
    const alheio = await prismaTest.insumo.create({
      data: {
        tenantId: outro.id, nome: "Alheio", unidadeBase: "g",
        custoInformado: new Prisma.Decimal("9"),
      },
    });

    const mapa = await precoPorInsumo(t.id);
    expect(mapa.has(alheio.id)).toBe(false);
  });
});
