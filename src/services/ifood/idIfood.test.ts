import { describe, it, expect } from "vitest";
import { idIfood, uuidV5 } from "./idIfood";

const MERCHANT = "c92287da-1eef-4629-89c7-ad954cad2ced";

describe("idIfood", () => {
  it("gera um UUID bem formado", () => {
    const id = idIfood(MERCHANT, "item", 42);

    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });

  it("implementa UUID v5 conforme a RFC 4122", () => {
    // Vetor de teste publicado: namespace DNS + "www.example.org".
    // Um v5 escrito à mão pode estar sutilmente errado (ordem dos bytes da
    // máscara, hash sobre o namespace em texto em vez de binário) e ainda
    // assim produzir algo com cara de UUID. Só o vetor conhecido pega isso.
    // Valor conferido contra a lib uuid (v5), implementação independente.
    const DNS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

    expect(uuidV5(DNS, "www.example.org")).toBe(
      "74738ff5-5367-5958-9aee-98fffdcd1876"
    );
  });

  // Propriedades que sustentam a decisão de derivar em vez de sortear. Passam
  // de imediato — são consequência do SHA-1, não design que eu guiei por teste.
  // Ficam aqui porque uma mudança futura na montagem do nome as quebraria em
  // silêncio, e o estrago (catálogo duplicado ou dois produtos com o mesmo id)
  // só apareceria na loja do cliente.

  it("o mesmo produto do mesmo merchant gera sempre o mesmo id", () => {
    expect(idIfood(MERCHANT, "item", 42)).toBe(idIfood(MERCHANT, "item", 42));
  });

  it("item e product do mesmo id local nao colidem", () => {
    // Um produto nosso vira DUAS entidades no iFood, com UUIDs distintos,
    // derivadas do mesmo id local. Se colidissem, o payload seria inválido.
    expect(idIfood(MERCHANT, "item", 42)).not.toBe(
      idIfood(MERCHANT, "product", 42)
    );
  });

  it("o mesmo id local em merchants diferentes nao colide", () => {
    const outro = "00000000-0000-0000-0000-000000000001";

    expect(idIfood(MERCHANT, "item", 42)).not.toBe(idIfood(outro, "item", 42));
  });

  it("ids locais diferentes nao colidem", () => {
    expect(idIfood(MERCHANT, "item", 42)).not.toBe(idIfood(MERCHANT, "item", 43));
  });

  it("o id se apresenta como v4, porque a API recusa v5", () => {
    // Verificado contra a API real: o mesmo payload com optionIds em v5 volta
    // 400 "each value in optionIds must be a UUID", e passa trocando apenas o
    // nibble de versao para 4. O validador deles exige @IsUUID('4').
    // O valor continua derivado — muda so como ele se declara.
    const id = idIfood(MERCHANT, "option", 7);

    expect(id[14]).toBe("4");
  });
});
