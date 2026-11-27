import { describe, it, expect } from "vitest";
import { mudancaManualPermitida } from "./mudancaManual";

describe("mudancaManualPermitida", () => {
  it("pedido do canal proprio pode ser finalizado no painel", () => {
    expect(mudancaManualPermitida("DELIVERY", "delivered")).toBe(true);
    expect(mudancaManualPermitida("PDV01", "pickup_completed")).toBe(true);
  });

  it("pedido do iFood NAO pode ser finalizado no painel", () => {
    // A API do iFood nao oferece operacao de conclusao para pedido entregue
    // pela loja — verificado, dez caminhos testados, todos 404. Quem conclui e
    // o iFood, e o evento CONCLUDED chega pelo polling. Deixar o operador
    // finalizar aqui criaria duas telas contando historias diferentes sobre o
    // mesmo pedido, sem nenhuma forma de reconciliar.
    expect(mudancaManualPermitida("IFOOD", "delivered")).toBe(false);
    expect(mudancaManualPermitida("IFOOD", "pickup_completed")).toBe(false);
  });

  it("pedido do iFood pode avancar ate a saida para entrega", () => {
    // Confirmar, preparar e despachar sao acoes que a API aceita de volta.
    expect(mudancaManualPermitida("IFOOD", "preparing")).toBe(true);
    expect(mudancaManualPermitida("IFOOD", "sent")).toBe(true);
    expect(mudancaManualPermitida("IFOOD", "ready_for_pickup")).toBe(true);
  });

  it("pedido do iFood pode ser cancelado no painel", () => {
    // Cancelamento existe na API (requestCancellation). O operador precisa
    // poder cancelar; travar isso deixaria a loja sem saida.
    expect(mudancaManualPermitida("IFOOD", "cancelled")).toBe(true);
  });
});
