import { describe, it, expect } from "vitest";
import { agruparEscolhas } from "../services/pedido/agruparEscolhas";

// Payload real da loja em producao: id repetido para dizer "2x".
describe("compatibilidade da loja antiga com o formato novo", () => {
  it("id repetido da loja antiga e quantidade do formato novo convergem", () => {
    const antigo = [
      { id: 7, product: { id: 70, nome: "Bacon", preco: 3 } },
      { id: 7, product: { id: 70, nome: "Bacon", preco: 3 } },
    ];
    const novo = [{ id: 7, quantidade: 2 }];
    expect(agruparEscolhas(antigo)).toEqual(agruparEscolhas(novo));
  });
});
