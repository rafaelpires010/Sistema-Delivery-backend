import { describe, it, expect } from "vitest";
import { proximoStatus, type PedidoLocal } from "./statusPedido";

const entrega = (status: PedidoLocal["status"]): PedidoLocal => ({
  status,
  is_retirada: false,
});

const retirada = (status: PedidoLocal["status"]): PedidoLocal => ({
  status,
  is_retirada: true,
});

describe("proximoStatus", () => {
  it("CONFIRMED move o pedido recebido para preparing", () => {
    expect(proximoStatus(entrega("received"), "CONFIRMED")).toBe("preparing");
  });

  it("entrega: CONCLUDED encerra como delivered", () => {
    expect(proximoStatus(entrega("preparing"), "CONCLUDED")).toBe("delivered");
  });

  it("retirada: CONCLUDED encerra como pickup_completed", () => {
    // O mesmo evento do iFood cai em estados diferentes conforme o ramo. Sem
    // olhar is_retirada, metade dos pedidos terminaria no status do outro
    // fluxo e o painel mostraria a esteira errada.
    expect(proximoStatus(retirada("ready_for_pickup"), "CONCLUDED")).toBe(
      "pickup_completed"
    );
  });

  it("retirada: READY_TO_PICKUP vira ready_for_pickup", () => {
    expect(proximoStatus(retirada("preparing"), "READY_TO_PICKUP")).toBe(
      "ready_for_pickup"
    );
  });

  it("entrega: READY_TO_PICKUP nao tem equivalente", () => {
    // No ramo de entrega, "pronto para retirada" significa pronto para o
    // entregador — e a nossa esteira de entrega vai de preparing direto para
    // delivered. Reconhece o evento e não mexe no pedido.
    expect(proximoStatus(entrega("preparing"), "READY_TO_PICKUP")).toBeNull();
  });

  it("evento que repete o status atual nao muda nada", () => {
    expect(proximoStatus(entrega("preparing"), "CONFIRMED")).toBeNull();
  });

  it("evento atrasado nao faz o pedido regredir", () => {
    expect(proximoStatus(entrega("delivered"), "CONFIRMED")).toBeNull();
  });

  it("retirada: evento atrasado nao regride de pickup_completed", () => {
    expect(
      proximoStatus(retirada("pickup_completed"), "READY_TO_PICKUP")
    ).toBeNull();
  });

  it("CANCELLED vence depois do pedido entregue", () => {
    expect(proximoStatus(entrega("delivered"), "CANCELLED")).toBe("cancelled");
  });

  it("CANCELLED vence depois da retirada concluida", () => {
    expect(proximoStatus(retirada("pickup_completed"), "CANCELLED")).toBe(
      "cancelled"
    );
  });

  it("CANCELLED repetido nao muda nada", () => {
    expect(proximoStatus(entrega("cancelled"), "CANCELLED")).toBeNull();
  });

  it("depois de cancelled, CONCLUDED nao reabre o pedido", () => {
    expect(proximoStatus(entrega("cancelled"), "CONCLUDED")).toBeNull();
  });

  it("PLACED em pedido ja recebido nao muda nada", () => {
    expect(proximoStatus(entrega("received"), "PLACED")).toBeNull();
  });

  it("evento desconhecido e ignorado", () => {
    expect(proximoStatus(entrega("received"), "ALGO_QUE_O_IFOOD_INVENTOU")).toBeNull();
  });

  it("entrega: DISPATCHED vira sent (saiu para entrega)", () => {
    expect(proximoStatus(entrega("preparing"), "DISPATCHED")).toBe("sent");
  });

  it("entrega: CONCLUDED apos sent vira delivered", () => {
    expect(proximoStatus(entrega("sent"), "CONCLUDED")).toBe("delivered");
  });

  it("entrega: evento atrasado nao regride de sent", () => {
    expect(proximoStatus(entrega("sent"), "CONFIRMED")).toBeNull();
  });

  it("retirada: DISPATCHED nao se aplica", () => {
    // Pedido que o cliente retira no balcao nao sai para entrega.
    expect(proximoStatus(retirada("preparing"), "DISPATCHED")).toBeNull();
  });
});
