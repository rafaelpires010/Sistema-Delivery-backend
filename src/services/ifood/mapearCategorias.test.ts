import { describe, it, expect } from "vitest";
import { mapearCategorias, type CategoriaLocal } from "./mapearCategorias";

function categoria(over: Partial<CategoriaLocal> = {}): CategoriaLocal {
  return {
    id: 10,
    nome: "Lanches",
    ativo: true,
    ifoodCategoryId: null,
    ...over,
  };
}

describe("mapearCategorias", () => {
  it("leva o nome e o id local no externalCode", () => {
    const [c] = mapearCategorias([categoria({ id: 10, nome: "Lanches" })]);

    expect(c.name).toBe("Lanches");
    expect(c.externalCode).toBe("10");
  });

  it("ordena por id: o cardapio nao pode embaralhar entre sincronizacoes", () => {
    // O index define a ordem das seções na loja do iFood. Se a consulta ao
    // banco vier sem ORDER BY, o Postgres pode devolver as linhas em ordens
    // diferentes a cada execução — e o cardápio do lojista se reorganizaria
    // sozinho a cada sincronização. Ordenar aqui torna isso impossível.
    const r = mapearCategorias([
      categoria({ id: 30, nome: "Sobremesas" }),
      categoria({ id: 10, nome: "Lanches" }),
      categoria({ id: 20, nome: "Bebidas" }),
    ]);

    expect(r.map((c) => c.externalCode)).toEqual(["10", "20", "30"]);
  });

  it("o index acompanha a ordem final", () => {
    const r = mapearCategorias([
      categoria({ id: 30 }),
      categoria({ id: 10 }),
      categoria({ id: 20 }),
    ]);

    expect(r.map((c) => c.index)).toEqual([0, 1, 2]);
  });

  it("nao muta a lista recebida", () => {
    const entrada = [categoria({ id: 30 }), categoria({ id: 10 })];

    mapearCategorias(entrada);

    expect(entrada.map((c) => c.id)).toEqual([30, 10]);
  });

  it("categoria ativa vai como AVAILABLE", () => {
    const [c] = mapearCategorias([categoria({ ativo: true })]);

    expect(c.status).toBe("AVAILABLE");
  });

  it("categoria inativa vai como UNAVAILABLE", () => {
    const [c] = mapearCategorias([categoria({ ativo: false })]);

    expect(c.status).toBe("UNAVAILABLE");
  });

  it("reenvia o ifoodCategoryId de uma categoria ja sincronizada", () => {
    const [c] = mapearCategorias([
      categoria({ ifoodCategoryId: "categoria-uuid" }),
    ]);

    expect(c.id).toBe("categoria-uuid");
  });

  it("omite o id quando a categoria ainda nao existe no iFood", () => {
    const [c] = mapearCategorias([categoria({ ifoodCategoryId: null })]);

    expect(c.id).toBeUndefined();
  });
});
