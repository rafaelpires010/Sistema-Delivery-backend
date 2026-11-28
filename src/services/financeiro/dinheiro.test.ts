import { describe, it, expect } from "vitest";
import { ehDinheiro } from "./dinheiro";

/**
 * A comparação que, se fosse estrita, zeraria o saldo da gaveta em silêncio.
 *
 * O schema documenta `tipo` como "CREDITO, DEBITO, PIX, BOLETO, DINHEIRO".
 * O que está gravado na produção do Ilma's é `dinheiro`, `cartao`, `pix` —
 * minúsculo. Comparar com a constante do comentário daria `false` em toda
 * venda em dinheiro, e o número nasceria sempre zero sem erro nenhum.
 */

describe("ehDinheiro", () => {
  it.each(["dinheiro", "Dinheiro", "DINHEIRO", "  dinheiro  "])(
    "reconhece %o, porque `tipo` é String livre e cada loja digita de um jeito",
    (t) => expect(ehDinheiro(t)).toBe(true)
  );

  it.each(["especie", "Espécie", "ESPÉCIE"])(
    "aceita %o, com ou sem acento",
    (t) => expect(ehDinheiro(t)).toBe(true)
  );

  it.each(["pix", "cartao", "CREDITO", "Débito", "boleto", "voucher"])(
    "%o não é gaveta: cai na conta",
    (t) => expect(ehDinheiro(t)).toBe(false)
  );

  it.each([null, undefined, ""])(
    "forma ausente (%o) não vira dinheiro por omissão",
    (t) => expect(ehDinheiro(t)).toBe(false)
  );

  it("não confunde quem apenas contém a palavra", () => {
    // "Dinheiro na entrega" é nome, não tipo. Se um dia alguém gravar isso
    // em `tipo`, é melhor falhar visivelmente do que acertar por acaso.
    expect(ehDinheiro("dinheiro na entrega")).toBe(false);
  });
});
