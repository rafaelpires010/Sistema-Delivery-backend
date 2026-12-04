import { describe, it, expect } from "vitest";
import { mudancaDeStatusPermitida } from "./statusTerminal";

describe("mudancaDeStatusPermitida", () => {
  describe("o pedido cancelado nao volta", () => {
    // O caso que motivou a regra: duas abas abertas, cancela numa, a outra
    // ainda mostra "Pendente" e oferece "Iniciar Preparo".
    it("recusa cancelled -> preparing", () => {
      const r = mudancaDeStatusPermitida("cancelled", "preparing");
      expect(r.ok).toBe(false);
    });

    it("recusa cancelled -> received", () => {
      expect(mudancaDeStatusPermitida("cancelled", "received").ok).toBe(false);
    });

    it("recusa cancelled -> delivered", () => {
      expect(mudancaDeStatusPermitida("cancelled", "delivered").ok).toBe(false);
    });

    it("recusa cancelled -> pickup_completed", () => {
      expect(mudancaDeStatusPermitida("cancelled", "pickup_completed").ok).toBe(
        false
      );
    });

    it("explica o estoque no motivo, e nao so 'nao pode'", () => {
      const r = mudancaDeStatusPermitida("cancelled", "preparing");
      if (r.ok) throw new Error("deveria ter recusado");
      expect(r.motivo).toMatch(/estoque/i);
    });
  });

  describe("reenviar o mesmo status", () => {
    // O painel reenvia o status corrente em duplo clique e em retentativa
    // de rede. Recusar isso viraria erro na cara do operador sem haver erro.
    it("aceita cancelled -> cancelled", () => {
      expect(mudancaDeStatusPermitida("cancelled", "cancelled").ok).toBe(true);
    });

    it("aceita preparing -> preparing", () => {
      expect(mudancaDeStatusPermitida("preparing", "preparing").ok).toBe(true);
    });
  });

  describe("a esteira normal continua livre", () => {
    it("aceita received -> preparing", () => {
      expect(mudancaDeStatusPermitida("received", "preparing").ok).toBe(true);
    });

    it("aceita preparing -> sent", () => {
      expect(mudancaDeStatusPermitida("preparing", "sent").ok).toBe(true);
    });

    it("aceita preparing -> ready_for_pickup", () => {
      expect(mudancaDeStatusPermitida("preparing", "ready_for_pickup").ok).toBe(
        true
      );
    });

    it("aceita sent -> delivered", () => {
      expect(mudancaDeStatusPermitida("sent", "delivered").ok).toBe(true);
    });

    it("aceita ready_for_pickup -> pickup_completed", () => {
      expect(
        mudancaDeStatusPermitida("ready_for_pickup", "pickup_completed").ok
      ).toBe(true);
    });
  });

  describe("cancelar continua possivel de qualquer ponto aberto", () => {
    it.each(["received", "preparing", "sent", "ready_for_pickup"])(
      "aceita %s -> cancelled",
      (atual) => {
        expect(mudancaDeStatusPermitida(atual, "cancelled").ok).toBe(true);
      }
    );
  });

  describe("voltar de um status final que nao mexeu em estoque", () => {
    // `delivered` e `pickup_completed` nao estornam nada: o estoque saiu no
    // nascimento do pedido. Quem clicou "Entregue" cedo demais precisa poder
    // corrigir, e permitir isso nao quebra invariante nenhuma.
    it("aceita delivered -> sent", () => {
      expect(mudancaDeStatusPermitida("delivered", "sent").ok).toBe(true);
    });

    it("aceita pickup_completed -> ready_for_pickup", () => {
      expect(
        mudancaDeStatusPermitida("pickup_completed", "ready_for_pickup").ok
      ).toBe(true);
    });
  });
});
