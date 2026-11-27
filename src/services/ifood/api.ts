import { criarTokenCache } from "./tokenCache";

/**
 * Acesso autenticado à Merchant API, compartilhado por todo o módulo.
 *
 * Um cache de token só para o processo inteiro: o iFood invalida o token
 * anterior a cada emissão, então worker e caminho de volta pedindo tokens
 * separados deixariam um dos dois com credencial morta na mão.
 */

let cache: ReturnType<typeof criarTokenCache> | null = null;

export function ifoodConfigurado(): boolean {
  return Boolean(
    process.env.IFOOD_BASE_URL &&
      process.env.IFOOD_CLIENT_ID &&
      process.env.IFOOD_CLIENT_SECRET
  );
}

function obterCache() {
  if (cache) return cache;

  const base = process.env.IFOOD_BASE_URL!;
  cache = criarTokenCache({
    agora: () => Date.now(),
    buscar: async () => {
      const r = await fetch(`${base}/authentication/v1.0/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grantType: "client_credentials",
          clientId: process.env.IFOOD_CLIENT_ID!,
          clientSecret: process.env.IFOOD_CLIENT_SECRET!,
        }),
      });
      if (!r.ok) throw new Error(`token: HTTP ${r.status}`);
      return r.json();
    },
  });
  return cache;
}

export async function chamarIfood(
  caminho: string,
  init: RequestInit = {}
): Promise<Response> {
  const token = obterCache();
  const base = process.env.IFOOD_BASE_URL!;

  const enviar = async () =>
    fetch(`${base}${caminho}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${await token.obter()}`,
      },
    });

  const r = await enviar();
  if (r.status !== 401) return r;

  // Token morreu antes da margem (secret rotacionado, acesso revogado). Uma
  // unica repeticao: se o token novo tambem toma 401, o problema e de
  // credencial e insistir so viraria laco.
  token.invalidar();
  return enviar();
}
