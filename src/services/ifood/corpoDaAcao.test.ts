import { describe, it, expect } from "vitest";
import { corpoDaAcao } from "./corpoDaAcao";

describe("corpoDaAcao", () => {
  it("confirmar, despachar e avisar pronto nao levam corpo", () => {
    for (const acao of ["confirm", "dispatch", "readyToPickup"] as const) {
      const r = corpoDaAcao(acao);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.corpo).toEqual({});
    }
  });

  it("cancelar SEM codigo e recusado", () => {
    // Nao existe motivo padrao seguro: cancelar com o motivo errado gera
    // penalidade para a loja no iFood. Sem a escolha do operador, nao envia.
    const r = corpoDaAcao("requestCancellation");

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.motivo).toMatch(/cancellationCode/);
  });

  it("cancelar COM codigo monta o corpo que a API exige", () => {
    const r = corpoDaAcao("requestCancellation", { codigo: "501" });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.corpo).toEqual({ cancellationCode: "501" });
  });

  it("o texto do motivo acompanha o codigo quando informado", () => {
    const r = corpoDaAcao("requestCancellation", {
      codigo: "501",
      descricao: "Item indisponivel",
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.corpo).toEqual({ cancellationCode: "501", reason: "Item indisponivel" });
    }
  });

  it("codigo em branco conta como ausente", () => {
    // Um select nao preenchido manda string vazia. Enviar isso seria o mesmo
    // que cancelar sem motivo, e a API recusaria com erro menos claro.
    const r = corpoDaAcao("requestCancellation", { codigo: "   " });

    expect(r.ok).toBe(false);
  });
});
