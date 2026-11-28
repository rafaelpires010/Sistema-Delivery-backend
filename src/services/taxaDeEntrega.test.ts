import { describe, it, expect } from "vitest";
import { taxaDeEntrega, type ZonaDeEntrega } from "./taxaDeEntrega";

/** A zona padrão com que toda loja nasce. */
const PADRAO: ZonaDeEntrega = {
  maxDistanceKm: 10,
  fixedFee: 5,
  fixedDistanceKm: 5,
  additionalKmFee: 1,
};

describe("taxa de entrega", () => {
  it("dentro da distância da taxa básica, paga só a básica", () => {
    expect(taxaDeEntrega(PADRAO, 0.2)).toBe(5);
    expect(taxaDeEntrega(PADRAO, 5)).toBe(5);
  });

  it("acima dela, soma por km COMEÇADO", () => {
    // 5,1 km paga igual a 6 km: é assim que a cobrança sempre funcionou.
    expect(taxaDeEntrega(PADRAO, 5.1)).toBe(6);
    expect(taxaDeEntrega(PADRAO, 6)).toBe(6);
    expect(taxaDeEntrega(PADRAO, 6.01)).toBe(7);
  });

  it("no limite exato da área, ainda entrega", () => {
    expect(taxaDeEntrega(PADRAO, 10)).toBe(10);
  });

  it("fora da área devolve null, NÃO zero", () => {
    // Zero diria "entrego de graça" — o oposto de "não entrego".
    expect(taxaDeEntrega(PADRAO, 10.01)).toBeNull();
  });

  it("frete grátis é configuração válida, não ausência de configuração", () => {
    const gratis = { ...PADRAO, fixedFee: 0, additionalKmFee: 0 };
    expect(taxaDeEntrega(gratis, 3)).toBe(0);
    expect(taxaDeEntrega(gratis, 9)).toBe(0);
    // E continua respeitando o limite da área.
    expect(taxaDeEntrega(gratis, 11)).toBeNull();
  });

  it("taxa básica cobrindo a área inteira vira preço único", () => {
    const unico = { ...PADRAO, fixedDistanceKm: 10 };
    expect(taxaDeEntrega(unico, 1)).toBe(5);
    expect(taxaDeEntrega(unico, 10)).toBe(5);
    expect(taxaDeEntrega(unico, 10.5)).toBeNull();
  });

  it("taxa básica zerada com adicional por km cobra só a distância", () => {
    const soPorKm = { ...PADRAO, fixedFee: 0, fixedDistanceKm: 0, additionalKmFee: 2 };
    expect(taxaDeEntrega(soPorKm, 0)).toBe(0);
    expect(taxaDeEntrega(soPorKm, 1)).toBe(2);
    expect(taxaDeEntrega(soPorKm, 2.5)).toBe(6);
  });
});
