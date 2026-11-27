/** Resposta do POST /authentication/v1.0/oauth/token. `expiresIn` vem em segundos. */
export type RespostaToken = {
  accessToken: string;
  expiresIn: number;
};

export type TokenCacheDeps = {
  buscar: () => Promise<RespostaToken>;
  agora: () => number;
  /**
   * Quanto antes do vencimento real o token passa a ser considerado velho.
   * Existe porque o token é validado no servidor do iFood no INÍCIO da
   * requisição: um token com 10s de vida sobrevive à checagem local e morre
   * no meio da chamada, devolvendo 401 para um pedido que já estava em curso.
   */
  margemSegundos?: number;
};

const MARGEM_PADRAO_SEGUNDOS = 300;

type Cacheado = {
  accessToken: string;
  validoAte: number;
};

export function criarTokenCache(deps: TokenCacheDeps) {
  const margemMs = (deps.margemSegundos ?? MARGEM_PADRAO_SEGUNDOS) * 1000;
  let cacheado: Cacheado | null = null;
  let emVoo: Promise<string> | null = null;

  async function renovar(): Promise<string> {
    const r = await deps.buscar();
    cacheado = {
      accessToken: r.accessToken,
      validoAte: deps.agora() + r.expiresIn * 1000,
    };
    return r.accessToken;
  }

  return {
    obter: async (): Promise<string> => {
      if (cacheado && deps.agora() < cacheado.validoAte - margemMs) {
        return cacheado.accessToken;
      }
      // Quem chega durante uma renovação em curso espera a mesma promise em
      // vez de abrir outra: o iFood invalida o token anterior a cada emissão,
      // então duas renovações concorrentes deixariam um dos chamadores com um
      // token já morto na mão.
      if (!emVoo) {
        emVoo = renovar().finally(() => {
          emVoo = null;
        });
      }
      return emVoo;
    },

    /** Descarta o token guardado. O chamador usa isto ao tomar 401. */
    invalidar: (): void => {
      cacheado = null;
    },
  };
}
