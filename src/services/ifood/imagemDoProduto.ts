import { chamarIfood } from "./api";

/**
 * Envio da foto do produto para o CDN do iFood.
 *
 * O campo `imagePath` do catalogo NAO aceita URL externa: e um caminho dentro
 * do CDN deles. Verificado contra a API — mandar a URL do nosso CloudFront e
 * aceito com HTTP 200 e produz algo como
 *   https://static-images.ifood.com.br/pratos/https://dcbqk...
 * que nao carrega em lugar nenhum. Falha silenciosa: nenhum erro, e a loja
 * fica com as fotos quebradas na vitrine.
 *
 * O caminho correto e subir a imagem primeiro e usar o caminho devolvido.
 */

export type EstadoDaImagem = {
  /** URL publica da imagem no nosso CloudFront. */
  img: string | null;
  /** Caminho devolvido pelo iFood no ultimo envio. */
  ifoodImagePath: string | null;
  /** Valor de `img` que gerou aquele caminho. */
  ifoodImagemOrigem: string | null;
};

export function precisaSubirImagem(estado: EstadoDaImagem): boolean {
  if (!estado.img) return false;

  // Nunca subiu, ou subiu sem registrar de qual imagem veio — neste segundo
  // caso nao da para saber se corresponde a atual, e reenviar e mais seguro
  // que deixar a foto errada na loja.
  if (!estado.ifoodImagePath || !estado.ifoodImagemOrigem) return true;

  // A chave carrega o instante do upload, entao trocar a foto muda a URL.
  return estado.img !== estado.ifoodImagemOrigem;
}


/** Extensoes que o cardapio aceita, mapeadas para o tipo MIME. */
const TIPO_POR_EXTENSAO: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * Descobre o tipo MIME real da imagem.
 *
 * Existe porque o multer-s3 nao define o Content-Type no upload: tudo que ja
 * subiu e servido como application/octet-stream. O iFood recusa o data URI com
 * esse tipo, e a mensagem de erro ("NotABase64") aponta para o lugar errado —
 * o base64 esta correto, o cabecalho do data URI e que nao.
 *
 * Devolve null quando nao da para saber. Chutar image/png para um arquivo que
 * nao e PNG faria o iFood aceitar um binario invalido e a loja exibir imagem
 * quebrada, que e pior do que falhar aqui.
 */
export function resolverTipoDaImagem(
  contentType: string | undefined,
  url: string
): string | null {
  const doServidor = contentType?.split(";")[0].trim();
  if (doServidor?.startsWith("image/")) return doServidor;

  // Sem a query string, e so o ultimo segmento: "v1.2/pasta/foto.png" tem
  // ponto no meio do caminho e nao pode confundir a leitura da extensao.
  const caminho = url.split("?")[0].split("#")[0];
  const arquivo = caminho.split("/").pop() ?? "";
  const ponto = arquivo.lastIndexOf(".");
  if (ponto < 0) return null;

  return TIPO_POR_EXTENSAO[arquivo.slice(ponto + 1).toLowerCase()] ?? null;
}

/**
 * Monta o data URI que o endpoint exige.
 *
 * Verificado contra a API: base64 puro e recusado com `NotABase64`, e a
 * mensagem engana — o base64 esta correto, o que falta e o prefixo.
 */
export function montarDataUri(
  contentType: string | undefined,
  bytes: Buffer
): string {
  // "image/jpeg; charset=binary" quebraria o cabecalho do data URI.
  const tipo = (contentType ?? "application/octet-stream").split(";")[0].trim();
  return `data:${tipo};base64,${bytes.toString("base64")}`;
}

/**
 * Baixa a imagem da nossa URL publica e a envia ao iFood.
 *
 * Fronteira de IO: sem teste unitario, porque testar contra um fetch falso
 * testaria o falso. As regras que decidem SE e o QUE enviar estao acima, com
 * teste. Verificada contra a API real.
 */
export async function subirImagemParaIfood(
  merchantId: string,
  urlDaImagem: string
): Promise<string> {
  const resposta = await fetch(urlDaImagem);
  if (!resposta.ok) {
    throw new Error(`baixar imagem ${urlDaImagem}: HTTP ${resposta.status}`);
  }

  const bytes = Buffer.from(await resposta.arrayBuffer());
  const tipo = resolverTipoDaImagem(
    resposta.headers.get("content-type") ?? undefined,
    urlDaImagem
  );
  if (!tipo) {
    throw new Error(
      `nao foi possivel identificar o tipo da imagem ${urlDaImagem}. ` +
        "O iFood so aceita data URI com tipo de imagem."
    );
  }
  const dataUri = montarDataUri(tipo, bytes);

  const envio = await chamarIfood(
    `/catalog/v2.0/merchants/${merchantId}/image/upload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: dataUri }),
    }
  );

  if (!envio.ok) {
    const corpo = await envio.text();
    throw new Error(`upload da imagem: HTTP ${envio.status} ${corpo.slice(0, 200)}`);
  }

  const { imagePath } = await envio.json();
  if (!imagePath) throw new Error("upload da imagem: resposta sem imagePath");

  return imagePath;
}
