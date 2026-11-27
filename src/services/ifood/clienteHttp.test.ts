import { describe, it, expect } from "vitest";
import { criarClienteIfood, type Envio, type Resposta } from "./clienteHttp";

/** Transporte controlável: registra o que foi enviado e devolve respostas em fila. */
function transporte(...respostas: Resposta[]) {
  const enviados: Envio[] = [];
  let i = 0;
  return {
    enviados,
    enviar: async (envio: Envio): Promise<Resposta> => {
      enviados.push(envio);
      return respostas[Math.min(i++, respostas.length - 1)];
    },
  };
}

const ok = (corpo: unknown = {}): Resposta => ({ status: 200, corpo });

function tokenFalso(valores: string[]) {
  let i = 0;
  return {
    invalidacoes: 0,
    obter: async () => valores[Math.min(i, valores.length - 1)],
    invalidar() {
      this.invalidacoes++;
      i++;
    },
  };
}

describe("criarClienteIfood", () => {
  it("assina a requisicao com o token corrente", async () => {
    const t = transporte(ok());
    const cliente = criarClienteIfood({
      token: tokenFalso(["tok-1"]),
      enviar: t.enviar,
      baseUrl: "https://merchant-api.ifood.com.br",
    });

    await cliente.requisitar({ metodo: "GET", caminho: "/merchant/v1.0/merchants" });

    expect(t.enviados[0].headers.Authorization).toBe("Bearer tok-1");
  });

  it("requisicao bem-sucedida nao e repetida", async () => {
    const t = transporte(ok());
    const cliente = criarClienteIfood({
      token: tokenFalso(["tok-1"]),
      enviar: t.enviar,
      baseUrl: "https://merchant-api.ifood.com.br",
    });

    await cliente.requisitar({ metodo: "GET", caminho: "/x" });

    expect(t.enviados).toHaveLength(1);
  });

  it("401 invalida o token e repete a requisicao uma vez", async () => {
    // O token pode morrer antes da margem: secret rotacionado, acesso revogado.
    // Sem isso, toda chamada falharia até a margem vencer sozinha.
    const t = transporte({ status: 401, corpo: {} }, ok({ ok: true }));
    const token = tokenFalso(["tok-velho", "tok-novo"]);
    const cliente = criarClienteIfood({
      token,
      enviar: t.enviar,
      baseUrl: "https://merchant-api.ifood.com.br",
    });

    const r = await cliente.requisitar({ metodo: "GET", caminho: "/x" });

    expect(r.status).toBe(200);
    expect(t.enviados).toHaveLength(2);
    expect(t.enviados[1].headers.Authorization).toBe("Bearer tok-novo");
    expect(token.invalidacoes).toBe(1);
  });

  it("401 persistente devolve a resposta em vez de repetir para sempre", async () => {
    const t = transporte({ status: 401, corpo: {} }, { status: 401, corpo: {} });
    const cliente = criarClienteIfood({
      token: tokenFalso(["tok-1", "tok-2"]),
      enviar: t.enviar,
      baseUrl: "https://merchant-api.ifood.com.br",
    });

    const r = await cliente.requisitar({ metodo: "GET", caminho: "/x" });

    expect(r.status).toBe(401);
    expect(t.enviados).toHaveLength(2);
  });

  it("monta a url juntando base e caminho", async () => {
    const t = transporte(ok());
    const cliente = criarClienteIfood({
      token: tokenFalso(["tok-1"]),
      enviar: t.enviar,
      baseUrl: "https://merchant-api.ifood.com.br",
    });

    await cliente.requisitar({
      metodo: "GET",
      caminho: "/merchant/v1.0/merchants",
    });

    expect(t.enviados[0].url).toBe(
      "https://merchant-api.ifood.com.br/merchant/v1.0/merchants"
    );
  });

  it("declara Content-Type json quando ha corpo", async () => {
    const t = transporte(ok());
    const cliente = criarClienteIfood({
      token: tokenFalso(["tok-1"]),
      enviar: t.enviar,
      baseUrl: "https://merchant-api.ifood.com.br",
    });

    await cliente.requisitar({
      metodo: "PUT",
      caminho: "/catalog/v2.0/items",
      corpo: { nome: "X-Salada" },
    });

    expect(t.enviados[0].headers["Content-Type"]).toBe("application/json");
  });

  it("omite Content-Type quando nao ha corpo", async () => {
    // GET com Content-Type declarado e sem body é um contrato quebrado; parte
    // dos gateways devolve 400 por isso.
    const t = transporte(ok());
    const cliente = criarClienteIfood({
      token: tokenFalso(["tok-1"]),
      enviar: t.enviar,
      baseUrl: "https://merchant-api.ifood.com.br",
    });

    await cliente.requisitar({ metodo: "GET", caminho: "/x" });

    expect(t.enviados[0].headers["Content-Type"]).toBeUndefined();
  });
});
