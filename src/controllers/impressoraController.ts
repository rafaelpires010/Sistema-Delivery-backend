import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { bytesDeVarias } from "../services/impressao/escpos";
import {
  destinoDa,
  lerConfiguracao,
} from "../services/impressao/configuracaoDaImpressora";
import {
  enviarParaImpressora,
  type ResultadoDoEnvio,
} from "../services/impressao/enviarParaImpressora";
import { linhasDaNota } from "../services/impressao/notaDoPedido";
import { carregarPedidoParaNota } from "../services/impressao/pedidoParaNota";
import {
  enfileirarNota,
  gerarTokenDoAgente,
  situacaoDaFila,
} from "../services/impressao/filaDeImpressao";

/**
 * A impressora da cozinha.
 *
 * QUEM IMPRIME E O SERVIDOR. O balcao roda num tablet, e o `print()` do
 * navegador ali so enxerga as impressoras do tablet. O tablet registra a
 * venda; esta casa manda os bytes para a termica — por IP, quando ela tem
 * rede propria, ou pelo compartilhamento do Windows, quando ela e USB num
 * computador.
 *
 * IMPRIMIR NUNCA DERRUBA A VENDA. O dinheiro ja entrou na gaveta; se a
 * impressora estiver sem papel, a venda continua gravada e a tela avisa que
 * a nota nao saiu — com o caminho para tentar de novo.
 */

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
}

function paraTela(impressora: {
  modo: string;
  host: string | null;
  porta: number;
  caminhoWindows: string | null;
  colunas: number;
  ativa: boolean;
  vias: number;
  viaAgente: boolean;
  tokenDoAgente: string | null;
  agenteVistoEm: Date | null;
}) {
  return {
    modo: impressora.modo,
    host: impressora.host,
    porta: impressora.porta,
    caminhoWindows: impressora.caminhoWindows,
    colunas: impressora.colunas,
    ativa: impressora.ativa,
    vias: impressora.vias,
    viaAgente: impressora.viaAgente,
    // O TOKEN NAO VOLTA, so se ele existe. Ele e mostrado uma unica vez, na
    // hora de gerar: uma tela que o reexibe a cada visita transforma "quem
    // pode abrir o painel" em "quem pode imprimir na loja para sempre".
    temToken: Boolean(impressora.tokenDoAgente),
    agenteVistoEm: impressora.agenteVistoEm,
  };
}

export const obterImpressora = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Estabelecimento não encontrado." });

    const impressora = await prisma.impressoraDaLoja.findUnique({
      where: { tenantId: tenant.id },
    });
    // `null` e resposta legitima: loja sem impressora cadastrada ainda
    // imprime pelo navegador, e a tela precisa saber disso para oferecer.
    return res.json({ impressora: impressora ? paraTela(impressora) : null });
  } catch (e) {
    console.error("Erro ao ler a impressora:", e);
    return res.status(500).json({ error: "Erro ao ler a impressora." });
  }
};

export const salvarImpressora = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Estabelecimento não encontrado." });

    const leitura = lerConfiguracao(req.body);
    if (!leitura.ok) return res.status(400).json({ error: leitura.erro });
    const c = leitura.configuracao;

    const impressora = await prisma.impressoraDaLoja.upsert({
      where: { tenantId: tenant.id },
      create: { tenantId: tenant.id, ...c },
      update: c,
    });

    return res.json({ impressora: paraTela(impressora) });
  } catch (e) {
    console.error("Erro ao salvar a impressora:", e);
    return res.status(500).json({ error: "Erro ao salvar a impressora." });
  }
};

/** Uma nota de mentira, com tudo que a de verdade tem. */
function notaDeTeste(colunas: number) {
  return linhasDaNota(
    {
      id: 0,
      origem: "BALCAO",
      quando: new Date(),
      cliente: "TESTE DE IMPRESSAO",
      telefone: null,
      endereco: null,
      referencia: null,
      retirada: true,
      observacao: "Se voce esta lendo isto, a impressora esta configurada.",
      formaPagamento: "Dinheiro",
      recebido: "50.00",
      itens: [
        {
          nome: "Lanche de teste",
          quantidade: 2,
          preco: "20.00",
          opcoes: [{ nome: "Opcao de teste", quantidade: 1, preco: "2.50" }],
        },
      ],
      subtotal: "45.00",
      entrega: "0",
      total: "45.00",
    },
    colunas
  );
}

export const testarImpressora = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Estabelecimento não encontrado." });

    // Testa o que foi ENVIADO, e nao o que esta gravado: assim da para
    // conferir o endereco antes de salvar uma configuracao que nao funciona.
    const leitura = lerConfiguracao(req.body);
    if (!leitura.ok) return res.status(400).json({ error: leitura.erro });
    const c = leitura.configuracao;

    const destino = destinoDa(c);
    if (!destino) return res.status(400).json({ error: "Configuração incompleta." });

    // O teste tem que percorrer o MESMO caminho da nota de verdade. Testar
    // pelo envio direto enquanto a operacao usa o agente provaria uma coisa
    // e deixaria a outra quebrada.
    if (c.viaAgente) {
      await enfileirarNota(prisma, {
        tenantId: tenant.id,
        orderId: null,
        linhas: notaDeTeste(c.colunas),
        destino,
        vias: 1,
        colunas: c.colunas,
      });
      return res.json({ ok: true, enfileirada: true });
    }

    const resultado = await enviarParaImpressora(
      bytesDeVarias(notaDeTeste(c.colunas), 1),
      destino
    );
    if (!resultado.ok) return res.status(502).json({ error: resultado.erro });

    return res.json({ ok: true });
  } catch (e) {
    console.error("Erro no teste de impressão:", e);
    return res.status(500).json({ error: "Erro ao testar a impressora." });
  }
};

/**
 * Imprime um pedido que ja existe. Serve a reimpressao do balcao e o botao
 * de imprimir da esteira — a mesma nota, o mesmo caminho.
 */
export async function imprimirPedidoDaLoja(
  tenantId: number,
  orderId: number
): Promise<ResultadoDoEnvio & { semImpressora?: true; enfileirada?: true }> {
  const impressora = await prisma.impressoraDaLoja.findUnique({ where: { tenantId } });
  if (!impressora || !impressora.ativa) {
    return { ok: false, erro: "Nenhuma impressora ativa cadastrada.", semImpressora: true };
  }

  const destino = destinoDa(impressora);
  if (!destino) {
    return { ok: false, erro: "Cadastro da impressora incompleto.", semImpressora: true };
  }

  const pedido = await carregarPedidoParaNota(tenantId, orderId);
  if (!pedido) return { ok: false, erro: "Pedido não encontrado." };

  const linhas = linhasDaNota(pedido, impressora.colunas);

  // Com o agente ligado, este servidor NAO fala com a impressora: ele esta
  // numa VPS e o endereco dela e da rede da loja. Grava na fila e volta; o
  // agente do balcao busca e imprime.
  //
  // `enfileirada` existe para a tela nao mentir. "Impresso" e uma afirmacao
  // sobre papel, e aqui ninguem viu papel nenhum — o maximo que se sabe e
  // que a nota foi encaminhada.
  if (impressora.viaAgente) {
    await enfileirarNota(prisma, {
      tenantId,
      orderId,
      linhas,
      destino,
      vias: impressora.vias,
      colunas: impressora.colunas,
    });
    return { ok: true, enfileirada: true };
  }

  return enviarParaImpressora(bytesDeVarias(linhas, impressora.vias), destino);
}

export const imprimirPedido = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Estabelecimento não encontrado." });

    const id = Number(req.params.orderId);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Pedido inválido." });
    }

    const r = await imprimirPedidoDaLoja(tenant.id, id);
    if (!r.ok) {
      // 409 quando nao ha impressora: a tela usa isso para oferecer a
      // impressao pelo navegador em vez de dizer que deu erro.
      return res.status(r.semImpressora ? 409 : 502).json({ error: r.erro });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error("Erro ao imprimir o pedido:", e);
    return res.status(500).json({ error: "Erro ao imprimir o pedido." });
  }
};

/**
 * A nota em texto, para a tela mostrar e para o navegador imprimir quando
 * nao ha impressora cadastrada. Mesma montagem da que vai para a termica:
 * um montador so, duas saidas.
 */
export const notaDoPedido = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Estabelecimento não encontrado." });

    const id = Number(req.params.orderId);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Pedido inválido." });
    }

    const impressora = await prisma.impressoraDaLoja.findUnique({
      where: { tenantId: tenant.id },
    });
    const pedido = await carregarPedidoParaNota(tenant.id, id);
    if (!pedido) return res.status(404).json({ error: "Pedido não encontrado." });

    const colunas = impressora?.colunas ?? 32;
    return res.json({ colunas, linhas: linhasDaNota(pedido, colunas) });
  } catch (e) {
    console.error("Erro ao montar a nota:", e);
    return res.status(500).json({ error: "Erro ao montar a nota." });
  }
};


/**
 * Gera (ou troca) o token do agente desta loja.
 *
 * O token volta UMA VEZ, aqui. Depois disso o painel so informa que existe.
 * Tela que reexibe segredo a qualquer momento transforma "quem consegue abrir
 * o painel" em "quem pode imprimir nesta loja para sempre" — e quem perdeu o
 * papel onde anotou prefere gerar outro a descobrir que qualquer um podia ler
 * o dele.
 *
 * Gerar de novo INVALIDA o anterior na mesma hora: e assim que se tira o
 * acesso de um computador que saiu da loja.
 */
export const gerarTokenDoAgenteDaLoja = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Estabelecimento não encontrado." });

    const token = gerarTokenDoAgente();
    await prisma.impressoraDaLoja.upsert({
      where: { tenantId: tenant.id },
      // Loja que ainda nao cadastrou impressora pode gerar o token antes:
      // instalar o agente e configurar a impressora sao duas tarefas, e
      // costumam acontecer em dias diferentes.
      create: { tenantId: tenant.id, modo: "WINDOWS", tokenDoAgente: token },
      update: { tokenDoAgente: token },
    });

    return res.json({ token });
  } catch (e) {
    console.error("Erro ao gerar o token do agente:", e);
    return res.status(500).json({ error: "Erro ao gerar o token." });
  }
};

/** Quantas notas esperam o agente, para a tela poder avisar antes de alguem
 *  reclamar que o pedido nao saiu. */
export const filaDaImpressora = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) return res.status(404).json({ error: "Estabelecimento não encontrado." });

    return res.json(await situacaoDaFila(prisma, tenant.id));
  } catch (e) {
    console.error("Erro ao ler a fila de impressão:", e);
    return res.status(500).json({ error: "Erro ao ler a fila." });
  }
};
