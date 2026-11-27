/**
 * Cliente HTTP do iFood: pega o token do cache e assina cada requisição.
 *
 * O transporte é injetado (`enviar`) em vez de chamar `fetch` direto: é o que
 * permite testar retry e cabeçalhos sem subir servidor nem tocar a rede.
 */

export type Envio = {
  url: string;
  metodo: string;
  headers: Record<string, string>;
  corpo?: unknown;
};

export type Resposta = {
  status: number;
  corpo: unknown;
};

export type Requisicao = {
  metodo: string;
  caminho: string;
  corpo?: unknown;
};

export type TokenDoCliente = {
  obter: () => Promise<string>;
  invalidar: () => void;
};

export type ClienteDeps = {
  token: TokenDoCliente;
  enviar: (envio: Envio) => Promise<Resposta>;
  baseUrl: string;
};

async function enviarAssinado(
  deps: ClienteDeps,
  req: Requisicao
): Promise<Resposta> {
  const token = await deps.token.obter();
  return deps.enviar({
    url: deps.baseUrl + req.caminho,
    metodo: req.metodo,
    headers: {
      Authorization: "Bearer " + token,
      // Só quando há corpo: GET declarando Content-Type sem body é contrato
      // quebrado e parte dos gateways responde 400.
      ...(req.corpo === undefined ? {} : { "Content-Type": "application/json" }),
    },
    corpo: req.corpo,
  });
}

export function criarClienteIfood(deps: ClienteDeps) {
  return {
    requisitar: async (req: Requisicao): Promise<Resposta> => {
      const resposta = await enviarAssinado(deps, req);
      if (resposta.status !== 401) return resposta;

      // O token morreu antes da margem (secret rotacionado, acesso revogado).
      // Uma única repetição: se o novo token também toma 401, o problema é de
      // credencial e insistir só transformaria a falha num laço.
      deps.token.invalidar();
      return enviarAssinado(deps, req);
    },
  };
}
