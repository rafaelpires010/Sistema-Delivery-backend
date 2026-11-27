import { chamarIfood } from "./api";

/**
 * Leitura das rotas de merchant da Merchant API.
 *
 * Adaptador de IO, como `transporteCatalogoIfood`: sem teste unitario, porque
 * testar um adaptador contra um fetch falso testaria o falso. Os formatos aqui
 * foram conferidos contra a API real antes de serem escritos.
 *
 * DOIS "STATUS" DIFERENTES, e confundi-los e o erro que esta tela existe para
 * evitar:
 *
 *   `merchant.status`  — o CADASTRO da loja no iFood (DISABLED, por exemplo).
 *                        Loja desabilitada nao recebe pedido nenhum, esteja a
 *                        que horas for.
 *   `/status`          — a OPERACAO de agora: aberta ou fechada neste minuto,
 *                        por canal de venda e por tipo de operacao.
 *
 * Uma loja pode responder "Loja aberta" na segunda e ainda assim ter o
 * cadastro desabilitado na primeira — foi exatamente o caso da loja de teste
 * em que isto foi verificado.
 */

export type MerchantResumo = {
  id: string;
  name: string;
  corporateName: string | null;
};

export type SituacaoOperacao = {
  /** "delivery", "takeout" — o mesmo par de ramos da esteira de pedidos. */
  operacao: string;
  canal: string;
  aberta: boolean;
  /** "OK", "CLOSED", ... como o iFood devolve. */
  estado: string;
  /** Texto do proprio iFood ("Loja aberta"). Ele conhece o motivo; nos nao. */
  titulo: string | null;
  detalhe: string | null;
};

export type MerchantDetalhe = {
  id: string;
  nome: string;
  razaoSocial: string | null;
  /** `true` quando o iFood marca a loja como de teste (`test: "TEST"`). */
  deTeste: boolean;
  /** Estado do CADASTRO, nao da operacao. */
  statusCadastro: string | null;
  /** Operacoes habilitadas no cadastro: delivery, takeout. */
  operacoes: string[];
  cidade: string | null;
  estado: string | null;
};

async function lerJson(r: Response, oQue: string): Promise<unknown> {
  if (!r.ok) {
    const corpo = await r.text();
    throw new ErroDoIfood(r.status, `${oQue}: HTTP ${r.status} ${corpo.slice(0, 200)}`);
  }
  return r.json();
}

/** Carrega o status HTTP junto: o chamador precisa distinguir 404 de 403. */
export class ErroDoIfood extends Error {
  constructor(public readonly status: number, mensagem: string) {
    super(mensagem);
    this.name = "ErroDoIfood";
  }
}

/**
 * As lojas que ESTAS credenciais alcancam.
 *
 * E a lista que o lojista escolhe na hora de vincular. Digitar um UUID de
 * cabeca seria pedir para errar um caractere e so descobrir quando o primeiro
 * pedido nao chegasse.
 */
export async function listarMerchants(): Promise<MerchantResumo[]> {
  const corpo = (await lerJson(
    await chamarIfood("/merchant/v1.0/merchants"),
    "listar merchants"
  )) as { id: string; name: string; corporateName?: string }[];

  return (Array.isArray(corpo) ? corpo : []).map((m) => ({
    id: m.id,
    name: m.name,
    corporateName: m.corporateName ?? null,
  }));
}

export async function obterMerchant(merchantId: string): Promise<MerchantDetalhe> {
  const m = (await lerJson(
    await chamarIfood(`/merchant/v1.0/merchants/${merchantId}`),
    "obter merchant"
  )) as Record<string, any>;

  return {
    id: m.id,
    nome: m.name,
    razaoSocial: m.corporateName ?? null,
    // O campo vem como string ("TEST"), nao booleano.
    deTeste: String(m.test ?? "").toUpperCase() === "TEST",
    statusCadastro: m.status ?? null,
    operacoes: Array.isArray(m.operations)
      ? m.operations.map((o: any) => String(o?.name ?? "")).filter(Boolean)
      : [],
    cidade: m.address?.city ?? null,
    estado: m.address?.state ?? null,
  };
}

export async function obterSituacao(merchantId: string): Promise<SituacaoOperacao[]> {
  const corpo = (await lerJson(
    await chamarIfood(`/merchant/v1.0/merchants/${merchantId}/status`),
    "obter status do merchant"
  )) as Record<string, any>[];

  return (Array.isArray(corpo) ? corpo : []).map((s) => ({
    operacao: String(s.operation ?? ""),
    canal: String(s.salesChannel ?? ""),
    aberta: Boolean(s.available),
    estado: String(s.state ?? ""),
    titulo: s.message?.title ?? null,
    // `subtitle` vem como string vazia quando nao ha o que dizer; vazio nao e
    // detalhe, e renderizar "" deixaria uma linha fantasma na tela.
    detalhe: s.message?.subtitle ? String(s.message.subtitle) : null,
  }));
}
