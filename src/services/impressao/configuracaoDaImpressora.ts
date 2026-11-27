import type { DestinoDeImpressao } from "./enviarParaImpressora";

/**
 * O cadastro da impressora, lido do corpo da requisicao.
 *
 * RECUSAR AQUI E O BARATO. Uma porta digitada errada so aparece como "nao
 * imprimiu" com a fila andando; um caminho de Windows sem as duas barras
 * tambem. Conferir no cadastro custa um aviso na tela, no momento em que
 * alguem esta justamente olhando para o campo.
 */

export type ModoDeImpressao = "REDE" | "WINDOWS";

export type ConfiguracaoLida = {
  /// Ligado, o servidor enfileira em vez de enviar, e o agente da loja
  /// imprime. Ver filaDeImpressao.ts.
  viaAgente: boolean;
  modo: ModoDeImpressao;
  host: string | null;
  porta: number;
  caminhoWindows: string | null;
  colunas: number;
  ativa: boolean;
  vias: number;
};

export type Leitura =
  | { ok: true; configuracao: ConfiguracaoLida }
  | { ok: false; erro: string };

/** Larguras que existem em bobina de cupom. */
export const COLUNAS_VALIDAS = [24, 32, 40, 42, 48];

export const MAX_VIAS = 5;

function inteiro(bruto: unknown): number | null {
  if (typeof bruto === "number") return Number.isInteger(bruto) ? bruto : null;
  if (typeof bruto === "string" && bruto.trim() !== "") {
    const n = Number(bruto.trim());
    return Number.isInteger(n) ? n : null;
  }
  return null;
}

function texto(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const limpo = bruto.trim();
  return limpo === "" ? null : limpo;
}

export function lerConfiguracao(corpo: any): Leitura {
  const modoBruto = texto(corpo?.modo)?.toUpperCase();
  if (modoBruto !== "REDE" && modoBruto !== "WINDOWS") {
    return { ok: false, erro: "Escolha como a impressora esta ligada: rede ou Windows." };
  }
  const modo = modoBruto as ModoDeImpressao;

  let host: string | null = null;
  let caminhoWindows: string | null = null;
  let porta = 9100;

  if (modo === "REDE") {
    host = texto(corpo?.host);
    if (host === null) {
      return { ok: false, erro: "Informe o IP da impressora na rede." };
    }
    if (/\s/.test(host)) {
      return { ok: false, erro: "O endereco da impressora nao pode ter espaco." };
    }
    const portaLida = corpo?.porta === undefined || corpo?.porta === null || corpo?.porta === ""
      ? 9100
      : inteiro(corpo?.porta);
    if (portaLida === null || portaLida < 1 || portaLida > 65535) {
      return { ok: false, erro: "Porta invalida. A das termicas em rede costuma ser 9100." };
    }
    porta = portaLida;
  } else {
    caminhoWindows = texto(corpo?.caminhoWindows);
    if (caminhoWindows === null) {
      return {
        ok: false,
        erro: "Informe o caminho da impressora compartilhada, no formato \\\\COMPUTADOR\\IMPRESSORA.",
      };
    }
    // Duas barras no comeco e o que distingue um compartilhamento de um
    // nome solto — e e o erro de digitacao mais comum aqui.
    if (!/^\\\\[^\\]+\\[^\\]+/.test(caminhoWindows)) {
      return {
        ok: false,
        erro: "O caminho precisa comecar com duas barras: \\\\COMPUTADOR\\IMPRESSORA.",
      };
    }
  }

  const colunasLidas = corpo?.colunas === undefined || corpo?.colunas === null || corpo?.colunas === ""
    ? 32
    : inteiro(corpo?.colunas);
  if (colunasLidas === null || !COLUNAS_VALIDAS.includes(colunasLidas)) {
    return {
      ok: false,
      erro: `Colunas deve ser uma destas: ${COLUNAS_VALIDAS.join(", ")}.`,
    };
  }

  const viasLidas = corpo?.vias === undefined || corpo?.vias === null || corpo?.vias === ""
    ? 1
    : inteiro(corpo?.vias);
  if (viasLidas === null || viasLidas < 1 || viasLidas > MAX_VIAS) {
    return { ok: false, erro: `Vias deve ser de 1 a ${MAX_VIAS}.` };
  }

  return {
    ok: true,
    configuracao: {
      modo,
      host,
      porta,
      caminhoWindows,
      colunas: colunasLidas,
      // Ausente = ligada: quem acabou de cadastrar quer imprimir.
      ativa: corpo?.ativa === undefined ? true : corpo?.ativa !== false,
      vias: viasLidas,
      // Ausente = desligado. Quem nao sabe o que e o agente tem o servidor
      // falando direto com a impressora, que e o comportamento antigo.
      viaAgente: corpo?.viaAgente === true,
    },
  };
}

/** Para onde mandar os bytes, a partir do que esta gravado. */
export function destinoDa(configuracao: {
  modo: string;
  host: string | null;
  porta: number;
  caminhoWindows: string | null;
}): DestinoDeImpressao | null {
  if (configuracao.modo === "REDE" && configuracao.host) {
    return { modo: "REDE", host: configuracao.host, porta: configuracao.porta };
  }
  if (configuracao.modo === "WINDOWS" && configuracao.caminhoWindows) {
    return { modo: "WINDOWS", caminho: configuracao.caminhoWindows };
  }
  // Cadastro pela metade: melhor nao imprimir do que imprimir em lugar nenhum
  // e deixar a tela dizendo que imprimiu.
  return null;
}
