import net from "net";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { execFile } from "child_process";

/**
 * Entregar os bytes na impressora, dos dois jeitos que existem na vida real.
 *
 * REDE: a termica tem IP e escuta ESC/POS cru na porta 9100 (o "JetDirect"
 * de sempre). O servidor abre um socket e escreve. Nenhum programa a mais em
 * computador nenhum.
 *
 * WINDOWS: a termica e USB, presa a um computador. Ela e instalada e
 * COMPARTILHADA la, e o servidor manda os bytes para o caminho de rede dela.
 * `copy /b` e o caminho certo aqui: ele fala com o spooler, que repassa os
 * bytes crus ao driver — escrever o arquivo "por cima" do compartilhamento
 * nao funciona.
 *
 * ISTO SO FUNCIONA COM O SERVIDOR NA LOJA. Se um dia a API subir para a
 * nuvem, o IP da impressora e o caminho do computador da cozinha deixam de
 * existir para ela — e ai o caminho passa a ser um agente rodando na loja.
 * Esta e a troca que o modo WINDOWS assume, e esta escrita aqui para a
 * proxima pessoa nao descobrir no dia da mudanca.
 */

export type DestinoDeImpressao =
  | { modo: "REDE"; host: string; porta: number }
  | { modo: "WINDOWS"; caminho: string };

export type ResultadoDoEnvio = { ok: true } | { ok: false; erro: string };

/** Tempo maximo esperando a impressora. Papel acabado trava a conexao. */
export const LIMITE_MS = 8000;

export async function enviarPorRede(
  bytes: Buffer,
  host: string,
  porta: number,
  limiteMs = LIMITE_MS
): Promise<ResultadoDoEnvio> {
  return new Promise((resolve) => {
    let respondido = false;
    const terminar = (resultado: ResultadoDoEnvio) => {
      if (respondido) return;
      respondido = true;
      socket.destroy();
      resolve(resultado);
    };

    const socket = net.createConnection({ host, port: porta });
    socket.setTimeout(limiteMs);

    socket.on("connect", () => {
      socket.write(bytes, () => {
        // `end` fecha pelo nosso lado; a termica ja recebeu os bytes.
        socket.end();
        terminar({ ok: true });
      });
    });
    socket.on("timeout", () =>
      terminar({
        ok: false,
        erro: `A impressora em ${host}:${porta} nao respondeu em ${Math.round(
          limiteMs / 1000
        )}s. Confira se ela esta ligada e na mesma rede.`,
      })
    );
    socket.on("error", (e: NodeJS.ErrnoException) =>
      terminar({ ok: false, erro: mensagemDeRede(e, host, porta) })
    );
  });
}

function mensagemDeRede(e: NodeJS.ErrnoException, host: string, porta: number): string {
  if (e.code === "ECONNREFUSED") {
    return `${host} recusou a conexao na porta ${porta}. E comum a porta certa ser 9100.`;
  }
  if (e.code === "EHOSTUNREACH" || e.code === "ENETUNREACH") {
    return `Nao ha caminho ate ${host}. O servidor e a impressora estao na mesma rede?`;
  }
  if (e.code === "ENOTFOUND") {
    return `O nome "${host}" nao foi encontrado na rede. Use o IP da impressora.`;
  }
  return `Falha ao falar com a impressora em ${host}:${porta}: ${e.message}`;
}

/** `execFile` com promessa, sem puxar dependencia nova. */
function rodar(
  comando: string,
  argumentos: string[],
  limiteMs: number
): Promise<{ ok: true } | { ok: false; erro: string }> {
  return new Promise((resolve) => {
    execFile(comando, argumentos, { timeout: limiteMs, windowsHide: true }, (erro, _saida, saidaDeErro) => {
      if (!erro) return resolve({ ok: true });
      const detalhe = (saidaDeErro || erro.message || "").trim().split("\n")[0];
      resolve({ ok: false, erro: detalhe || "falha ao enviar para a impressora" });
    });
  });
}

export async function enviarParaWindows(
  bytes: Buffer,
  caminho: string,
  limiteMs = LIMITE_MS,
  executar = rodar
): Promise<ResultadoDoEnvio> {
  const arquivo = path.join(
    os.tmpdir(),
    `nota-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`
  );
  try {
    await fs.writeFile(arquivo, bytes);
    const r = await executar("cmd", ["/c", "copy", "/b", arquivo, caminho], limiteMs);
    if (!r.ok) {
      return {
        ok: false,
        erro: `Nao foi possivel enviar para ${caminho}: ${r.erro}. A impressora precisa estar COMPARTILHADA no Windows com esse nome.`,
      };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, erro: `Falha ao preparar a nota: ${e?.message ?? e}` };
  } finally {
    // O arquivo temporario nao sobrevive ao envio: ele e so o veiculo.
    await fs.unlink(arquivo).catch(() => undefined);
  }
}

export async function enviarParaImpressora(
  bytes: Buffer,
  destino: DestinoDeImpressao,
  limiteMs = LIMITE_MS
): Promise<ResultadoDoEnvio> {
  if (destino.modo === "REDE") {
    return enviarPorRede(bytes, destino.host, destino.porta, limiteMs);
  }
  return enviarParaWindows(bytes, destino.caminho, limiteMs);
}
