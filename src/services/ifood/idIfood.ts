import { createHash } from "crypto";

/**
 * UUID determinístico para as entidades que o iFood exige que NÓS geremos:
 * item, product, optionGroup e option. (Categoria é exceção — ali o id vem do
 * servidor no POST.)
 *
 * Por que determinístico em vez de randomUUID + gravar no banco: o id deixa de
 * depender do write-back. Se a sincronização enviar o catálogo e falhar antes
 * de salvar os ids, a próxima execução deriva exatamente os mesmos UUIDs e o
 * PUT atualiza em vez de duplicar. Com id aleatório, essa mesma falha criaria
 * um cardápio inteiro duplicado na loja.
 *
 * O merchantId entra na derivação porque o id local se repete entre tenants:
 * sem ele, o produto 42 da loja A e o 42 da loja B colidiriam.
 *
 * Implementa UUID v5 (SHA-1) a mão para não trazer dependência nova por 20
 * linhas. O namespace é arbitrário e fixo: só precisa ser estável para sempre.
 */

/** Namespace nosso. NUNCA mudar: mudar aqui re-cria todo o catálogo de todas as lojas. */
const NAMESPACE = "6f0d4a9e-3c21-4b7d-9a52-8e1f0c6b4d33";

export type EscopoIfood = "item" | "product" | "optionGroup" | "option";

function uuidParaBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replace(/-/g, ""), "hex");
}

/** UUID v5 (SHA-1) da RFC 4122. Exportado para poder ser validado contra o vetor oficial. */
export function uuidV5(namespace: string, nome: string): string {
  const hash = createHash("sha1")
    .update(uuidParaBytes(namespace))
    .update(nome, "utf8")
    .digest();

  const b = Buffer.from(hash.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50; // versao 5
  b[8] = (b[8] & 0x3f) | 0x80; // variante RFC 4122

  const h = b.toString("hex");
  return [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20)].join("-");
}

/**
 * O iFood valida os ids do catalogo com @IsUUID("4") — verificado contra a API:
 * o mesmo payload com optionIds em v5 volta 400 "each value in optionIds must
 * be a UUID", e passa trocando apenas o nibble de versao para 4.
 *
 * Entao derivamos por v5 (deterministico) e reescrevemos a versao para 4. O id
 * deixa de ser um v5 valido pela RFC e passa a se declarar aleatorio sem ser —
 * deliberado, e a unica forma de manter determinismo com esse validador.
 */
function comVersao4(uuid: string): string {
  return uuid.slice(0, 14) + "4" + uuid.slice(15);
}

export function idIfood(
  merchantId: string,
  escopo: EscopoIfood,
  idLocal: number
): string {
  return comVersao4(uuidV5(NAMESPACE, `${merchantId}:${escopo}:${idLocal}`));
}
