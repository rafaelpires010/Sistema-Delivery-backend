import { describe, it, expect } from "vitest";
import { acaoIfoodPara } from "./acaoIfood";

describe("acaoIfoodPara", () => {
  it("aceitar o pedido no painel confirma no iFood", () => {
    expect(acaoIfoodPara("preparing", false)).toBe("confirm");
    expect(acaoIfoodPara("preparing", true)).toBe("confirm");
  });

  it("entrega: sent despacha no iFood", () => {
    expect(acaoIfoodPara("sent", false)).toBe("dispatch");
  });

  it("retirada: ready_for_pickup avisa que esta pronto para retirada", () => {
    expect(acaoIfoodPara("ready_for_pickup", true)).toBe("readyToPickup");
  });

  it("cancelar no painel pede cancelamento no iFood", () => {
    expect(acaoIfoodPara("cancelled", false)).toBe("requestCancellation");
  });

  it("received nao dispara acao", () => {
    // O pedido ja nasce colocado no iFood; nao ha o que avisar de volta.
    expect(acaoIfoodPara("received", false)).toBeNull();
  });

  it("estados finais nao disparam acao", () => {
    // Quem conclui o pedido e o iFood, a partir do dispatch ou da retirada.
    // Mandar algo aqui seria inventar uma chamada que a API nao espera.
    expect(acaoIfoodPara("delivered", false)).toBeNull();
    expect(acaoIfoodPara("pickup_completed", true)).toBeNull();
  });

  it("sent em pedido de retirada nao faz sentido e nao dispara acao", () => {
    expect(acaoIfoodPara("sent", true)).toBeNull();
  });

  it("ready_for_pickup em pedido de entrega nao dispara acao", () => {
    expect(acaoIfoodPara("ready_for_pickup", false)).toBeNull();
  });
});
