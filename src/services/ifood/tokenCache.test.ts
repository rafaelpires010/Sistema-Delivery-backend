import { describe, it, expect } from "vitest";
import { criarTokenCache, type RespostaToken } from "./tokenCache";

/** Fonte de token controlável: conta as buscas e devolve valores em sequência. */
function fonte(...respostas: RespostaToken[]) {
  let chamadas = 0;
  return {
    get chamadas() {
      return chamadas;
    },
    buscar: async () => {
      const r = respostas[Math.min(chamadas, respostas.length - 1)];
      chamadas++;
      return r;
    },
  };
}

const token = (accessToken: string, expiresIn = 21600): RespostaToken => ({
  accessToken,
  expiresIn,
});

describe("criarTokenCache", () => {
  it("busca o token na primeira chamada", async () => {
    const f = fonte(token("abc"));
    const cache = criarTokenCache({ buscar: f.buscar, agora: () => 0 });

    expect(await cache.obter()).toBe("abc");
    expect(f.chamadas).toBe(1);
  });

  it("reaproveita o token enquanto ele ainda vale", async () => {
    const f = fonte(token("abc"), token("xyz"));
    const cache = criarTokenCache({ buscar: f.buscar, agora: () => 0 });

    await cache.obter();
    expect(await cache.obter()).toBe("abc");
    expect(f.chamadas).toBe(1);
  });

  it("renova antes do vencimento, respeitando a margem de seguranca", async () => {
    // Um token que vence em 30s é inútil: a requisição que o usa pode levar
    // mais que isso e voltar 401. A margem força a renovação antes disso.
    const f = fonte(token("abc"), token("xyz"));
    let agora = 0;
    const cache = criarTokenCache({
      buscar: f.buscar,
      agora: () => agora,
      margemSegundos: 600,
    });

    await cache.obter();
    agora = (21600 - 500) * 1000; // ainda válido, mas já dentro da margem

    expect(await cache.obter()).toBe("xyz");
    expect(f.chamadas).toBe(2);
  });

  it("chamadas simultaneas disparam uma unica busca", async () => {
    // O worker de polling, a sincronização de catálogo e a confirmação de um
    // pedido podem pedir token no mesmo tick. Sem deduplicação, cada um abre
    // uma requisição de token e os tokens seguintes invalidam os anteriores.
    const f = fonte(token("abc"), token("xyz"));
    const cache = criarTokenCache({ buscar: f.buscar, agora: () => 0 });

    const [a, b] = await Promise.all([cache.obter(), cache.obter()]);

    expect([a, b]).toEqual(["abc", "abc"]);
    expect(f.chamadas).toBe(1);
  });

  it("invalidar() forca a proxima chamada a buscar um token novo", async () => {
    // Quando a API devolve 401, o token em mãos morreu antes da hora (revogado,
    // secret rotacionado). Sem isso o cache insistiria no token morto até a
    // margem vencer, e toda chamada no intervalo falharia.
    const f = fonte(token("abc"), token("xyz"));
    const cache = criarTokenCache({ buscar: f.buscar, agora: () => 0 });

    await cache.obter();
    cache.invalidar();

    expect(await cache.obter()).toBe("xyz");
    expect(f.chamadas).toBe(2);
  });

  it("falha na busca nao trava o cache: a chamada seguinte tenta de novo", async () => {
    let chamadas = 0;
    const buscar = async () => {
      chamadas++;
      if (chamadas === 1) throw new Error("503 do iFood");
      return token("abc");
    };
    const cache = criarTokenCache({ buscar, agora: () => 0 });

    await expect(cache.obter()).rejects.toThrow("503 do iFood");

    expect(await cache.obter()).toBe("abc");
    expect(chamadas).toBe(2);
  });
});
