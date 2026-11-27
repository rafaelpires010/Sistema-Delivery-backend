import { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma";
import {
  marcarEntregue,
  marcarFalha,
  proximasDaFila,
} from "../services/impressao/filaDeImpressao";
import { bytesDeVarias } from "../services/impressao/escpos";

/**
 * As rotas que o agente da loja consome.
 *
 * O agente roda sem ninguem na frente, num computador do balcao. Por isso ele
 * NAO usa o login de uma pessoa: tem um token proprio, por loja, que pode ser
 * trocado no painel sem derrubar o acesso de ninguem. Um JWT de usuario aqui
 * significaria guardar a credencial de alguem num arquivo no balcao e
 * renova-la a cada expiracao — ou nunca expirar, que e pior.
 *
 * Tudo que estas rotas fazem e escopado pelo tenant do token. O agente nunca
 * informa de que loja e: isso e deduzido do segredo que ele apresenta.
 */

/** Com que frequencia vale gravar "o agente apareceu". */
const INTERVALO_DO_VISTO_MS = 30_000;

type RequisicaoDoAgente = Request & { tenantDoAgente?: number };

/**
 * Identifica o agente pelo token e anexa a loja dele a requisicao.
 *
 * O token vem num cabecalho, e nao na URL: URL vai para log de servidor, para
 * historico de proxy e para mensagem de erro, e um segredo que passeia por
 * esses tres lugares nao e mais segredo.
 */
export async function autenticarAgente(
  req: RequisicaoDoAgente,
  res: Response,
  next: NextFunction
) {
  const token = req.header("x-agente-token")?.trim();
  if (!token) {
    return res.status(401).json({ error: "Token do agente ausente." });
  }

  const impressora = await prisma.impressoraDaLoja.findUnique({
    where: { tokenDoAgente: token },
    select: { tenantId: true, ativa: true, viaAgente: true, agenteVistoEm: true },
  });

  if (!impressora) {
    return res.status(401).json({ error: "Token do agente invalido." });
  }

  // Token valido mas agente desligado no painel: 403, e nao 401. A diferenca
  // importa para quem le o log do agente — 401 manda conferir o token, 403
  // manda conferir a configuracao.
  if (!impressora.viaAgente || !impressora.ativa) {
    return res
      .status(403)
      .json({ error: "A impressao pelo agente esta desligada no painel." });
  }

  // "Visto por ultimo" com intervalo: o agente pergunta a cada 3 segundos, e
  // gravar toda vez seriam 1.200 escritas por hora por loja para responder
  // uma pergunta cuja precisao util e de minutos.
  const visto = impressora.agenteVistoEm?.getTime() ?? 0;
  if (Date.now() - visto > INTERVALO_DO_VISTO_MS) {
    await prisma.impressoraDaLoja.update({
      where: { tenantId: impressora.tenantId },
      data: { agenteVistoEm: new Date() },
    });
  }

  req.tenantDoAgente = impressora.tenantId;
  next();
}

/**
 * O que falta imprimir, JA EM BYTES.
 *
 * O ESC/POS e montado AQUI, e nao no agente, de proposito. O agente e um cano:
 * recebe bytes e um endereco, escreve num e outro. Se ele montasse a nota,
 * existiriam duas versoes do mesmo layout — uma no servidor, para o caminho
 * direto e para a impressao pelo navegador, outra no balcao — e no dia em que
 * alguem mudasse uma, a loja passaria a imprimir duas notas diferentes sem
 * ninguem entender por que.
 *
 * Tem o efeito colateral bom de o agente nunca precisar de atualizacao quando
 * a nota muda: corte, negrito, largura e acento mudam no servidor e a loja
 * recebe pronto.
 *
 * `linhas` vai junto so para o log do agente mostrar o que ele imprimiu.
 */
export const buscarFila = async (req: RequisicaoDoAgente, res: Response) => {
  try {
    const notas = await proximasDaFila(prisma, req.tenantDoAgente!);

    return res.json({
      notas: notas.map((n) => ({
        id: n.id,
        orderId: n.orderId,
        destino: n.destino,
        tentativas: n.tentativas,
        linhas: n.linhas.map((l) => l.texto),
        bytes: bytesDeVarias(n.linhas, n.vias).toString("base64"),
      })),
    });
  } catch (e) {
    console.error("Erro ao ler a fila de impressao:", e);
    return res.status(500).json({ error: "Erro ao ler a fila." });
  }
};

export const confirmarImpressao = async (req: RequisicaoDoAgente, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Nota invalida." });
    }

    const achou = await marcarEntregue(prisma, req.tenantDoAgente!, id);
    // 404 e nao 200: confirmar o que nao existe (ou o que ja foi confirmado)
    // e sinal de agente fora de sincronia, e o log dele precisa dizer isso.
    if (!achou) return res.status(404).json({ error: "Nota nao esta na fila." });

    return res.json({ ok: true });
  } catch (e) {
    console.error("Erro ao confirmar impressao:", e);
    return res.status(500).json({ error: "Erro ao confirmar." });
  }
};

export const relatarFalha = async (req: RequisicaoDoAgente, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Nota invalida." });
    }

    const erro = String(req.body?.erro ?? "").trim() || "Falha sem descricao.";
    const achou = await marcarFalha(prisma, req.tenantDoAgente!, id, erro);
    if (!achou) return res.status(404).json({ error: "Nota nao esta na fila." });

    return res.json({ ok: true });
  } catch (e) {
    console.error("Erro ao registrar falha de impressao:", e);
    return res.status(500).json({ error: "Erro ao registrar a falha." });
  }
};
