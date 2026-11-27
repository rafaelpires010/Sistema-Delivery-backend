#!/usr/bin/env node
"use strict";

/**
 * Agente de impressao do Bevon.
 *
 * Roda no computador da loja. Pergunta ao servidor, a cada poucos segundos, se
 * ha nota para imprimir; recebe os bytes prontos e o endereco da impressora;
 * escreve na termica; confirma.
 *
 * POR QUE ELE EXISTE: o servidor esta numa VPS e a impressora esta na rede da
 * loja. Enderecos como 192.168.x.x so existem de dentro dali. O navegador
 * tambem nao serve de ponte: print() no tablet so enxerga as impressoras do
 * proprio tablet, e pagina HTTPS nao pode falar com endereco HTTP da rede
 * local.
 *
 * ELE SO PUXA, NUNCA RECEBE. Nao abre porta, nao precisa de IP fixo, nao pede
 * nada ao roteador. Funciona atras de qualquer NAT, inclusive internet movel.
 *
 * NAO MONTA NOTA. Os bytes chegam prontos do servidor. Se ele montasse,
 * existiriam duas versoes do mesmo layout e elas divergiriam no primeiro
 * ajuste. Efeito colateral bom: mudanca na nota nao exige atualizar o agente.
 *
 * Sem dependencia nenhuma, de proposito: "node agente.js" e so. Instalar no
 * balcao nao deveria exigir npm install nem internet no momento da instalacao.
 */

const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const { execFile } = require("child_process");

const CONFIG = path.join(__dirname, "config.json");
const LOG = path.join(__dirname, "agente.log");

/** De quanto em quanto tempo perguntar. Para nota de cozinha, 3s e
 *  imperceptivel; menos que isso so gasta rede para ouvir "nada ainda". */
const INTERVALO_MS = 3000;

/** Quando a rede cai, nao adianta insistir no mesmo ritmo: espera mais. */
const INTERVALO_COM_ERRO_MS = 15000;

/** Tempo maximo esperando a impressora aceitar os bytes. */
const LIMITE_DA_IMPRESSORA_MS = 8000;

function registrar(nivel, mensagem) {
  const linha = new Date().toISOString() + " [" + nivel + "] " + mensagem;
  console.log(linha);
  try {
    // Log em arquivo porque a janela do agente fecha e leva junto o historico
    // — e a pergunta "por que a nota das 19h nao saiu?" e sempre feita depois.
    fs.appendFileSync(LOG, linha + os.EOL);
  } catch (e) {
    // Disco cheio ou pasta sem permissao nao pode impedir de imprimir.
  }
}

function lerConfig() {
  if (!fs.existsSync(CONFIG)) {
    registrar("ERRO", "Nao achei " + CONFIG + ". Copie config.exemplo.json para config.json e preencha.");
    process.exit(1);
  }
  let c;
  try {
    c = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  } catch (e) {
    registrar("ERRO", "config.json invalido: " + e.message);
    process.exit(1);
  }
  if (!c.api || !c.token) {
    registrar("ERRO", "config.json precisa de 'api' e 'token'.");
    process.exit(1);
  }
  c.api = String(c.api).replace(/\/+$/, "");
  return c;
}

/** Termica com rede propria: bytes crus na porta 9100. */
function imprimirPorRede(bytes, host, porta) {
  return new Promise(function (resolve) {
    const socket = new net.Socket();
    let respondido = false;
    function terminar(r) {
      if (respondido) return;
      respondido = true;
      socket.destroy();
      resolve(r);
    }

    socket.setTimeout(LIMITE_DA_IMPRESSORA_MS, function () {
      terminar({ ok: false, erro: "A impressora " + host + ":" + porta + " nao respondeu." });
    });

    socket.on("error", function (e) {
      const conhecidos = {
        ECONNREFUSED: "A impressora " + host + ":" + porta + " recusou a conexao. Ela esta ligada?",
        EHOSTUNREACH: "Nao ha caminho ate " + host + ". Confira o IP e a rede.",
        ENOTFOUND: "Nao encontrei " + host + " na rede.",
        ETIMEDOUT: "A impressora " + host + ":" + porta + " nao respondeu a tempo.",
      };
      terminar({ ok: false, erro: conhecidos[e.code] || "Erro de rede: " + e.message });
    });

    socket.connect(porta, host, function () {
      socket.end(bytes, function () {
        terminar({ ok: true });
      });
    });
  });
}

/**
 * Termica USB instalada no Windows: os bytes vao pelo spooler.
 *
 * "copy /b" e o caminho que funciona sem biblioteca nenhuma e sem driver
 * especial — o mesmo que o servidor usava quando rodava aqui dentro.
 */
function imprimirPorWindows(bytes, caminho) {
  return new Promise(function (resolve) {
    const temporario = path.join(os.tmpdir(), "bevon-nota-" + Date.now() + ".bin");
    try {
      fs.writeFileSync(temporario, bytes);
    } catch (e) {
      resolve({ ok: false, erro: "Nao consegui gravar o arquivo temporario: " + e.message });
      return;
    }

    execFile(
      "cmd",
      ["/c", "copy", "/b", temporario, caminho],
      { timeout: LIMITE_DA_IMPRESSORA_MS, windowsHide: true },
      function (erro, _saida, saidaDeErro) {
        try {
          fs.unlinkSync(temporario);
        } catch (e) {
          // Arquivo temporario orfao e sujeira, nao falha de impressao.
        }
        if (!erro) {
          resolve({ ok: true });
          return;
        }
        const texto = String(saidaDeErro || erro.message);
        const perdida = /nao e reconhecido|not recognized|nao foi encontrado|cannot find/i.test(texto);
        resolve({
          ok: false,
          erro: perdida
            ? "Nao achei a impressora em " + caminho + ". Ela esta COMPARTILHADA com esse nome?"
            : texto.trim(),
        });
      }
    );
  });
}

function imprimir(bytes, destino) {
  if (destino && destino.modo === "REDE") {
    return imprimirPorRede(bytes, destino.host, destino.porta || 9100);
  }
  if (destino && destino.modo === "WINDOWS") {
    return imprimirPorWindows(bytes, destino.caminho);
  }
  return Promise.resolve({ ok: false, erro: "Destino desconhecido: " + JSON.stringify(destino) });
}

async function chamar(config, caminho, opcoes) {
  opcoes = opcoes || {};
  const cabecalhos = Object.assign(
    { "x-agente-token": config.token, "Content-Type": "application/json" },
    opcoes.headers || {}
  );
  const r = await fetch(config.api + caminho, Object.assign({}, opcoes, { headers: cabecalhos }));
  if (!r.ok) {
    let corpo = "";
    try {
      corpo = await r.text();
    } catch (e) {
      corpo = "";
    }
    const e = new Error("HTTP " + r.status + " " + corpo.slice(0, 200));
    e.status = r.status;
    throw e;
  }
  try {
    return await r.json();
  } catch (e) {
    return {};
  }
}

async function umaRodada(config) {
  const resposta = await chamar(config, "/agente/impressao/fila");
  const notas = resposta.notas || [];
  if (notas.length === 0) return 0;

  for (const nota of notas) {
    const bytes = Buffer.from(nota.bytes, "base64");
    const resultado = await imprimir(bytes, nota.destino);

    if (resultado.ok) {
      await chamar(config, "/agente/impressao/fila/" + nota.id + "/concluido", { method: "POST" });
      const oQue = nota.orderId ? "pedido #" + nota.orderId : "teste de impressao";
      registrar("OK", "Nota " + nota.id + " (" + oQue + ") impressa.");
    } else {
      // A falha e CONTADA NO SERVIDOR, nao aqui: o agente pode ser reiniciado
      // a qualquer momento, e uma contagem na memoria dele zeraria junto,
      // fazendo a mesma nota ruim ser tentada para sempre.
      await chamar(config, "/agente/impressao/fila/" + nota.id + "/falhou", {
        method: "POST",
        body: JSON.stringify({ erro: resultado.erro }),
      }).catch(function () {});
      registrar("FALHA", "Nota " + nota.id + ": " + resultado.erro);
    }
  }
  return notas.length;
}

async function principal() {
  const config = lerConfig();
  registrar(
    "INICIO",
    "Agente ligado. Servidor: " + config.api + ". Perguntando a cada " + INTERVALO_MS / 1000 + "s."
  );

  let intervalo = INTERVALO_MS;
  let ultimoErro = "";

  for (;;) {
    try {
      await umaRodada(config);
      if (intervalo !== INTERVALO_MS) {
        registrar("INICIO", "Conexao com o servidor restabelecida.");
        intervalo = INTERVALO_MS;
        ultimoErro = "";
      }
    } catch (e) {
      // 401 e 403 sao problema de configuracao, nao de rede: insistir nao
      // resolve, e o log precisa dizer o que fazer em vez de repetir numero.
      if (e.status === 401) {
        registrar("ERRO", "Token recusado. Gere um novo no painel (Impressora > Agente) e atualize o config.json.");
      } else if (e.status === 403) {
        registrar("ERRO", "A impressao pelo agente esta desligada no painel desta loja.");
      } else if (e.message !== ultimoErro) {
        // So registra erro de rede quando ele MUDA: servidor fora do ar por
        // uma hora encheria o arquivo com a mesma linha 1.200 vezes.
        registrar("ERRO", "Sem contato com o servidor: " + e.message);
        ultimoErro = e.message;
      }
      intervalo = INTERVALO_COM_ERRO_MS;
    }

    await new Promise(function (r) {
      setTimeout(r, intervalo);
    });
  }
}

principal();
