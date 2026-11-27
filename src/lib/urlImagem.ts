/**
 * Monta a URL publica de uma imagem a partir da chave do objeto no S3.
 *
 * O bucket e PRIVADO: Block Public Access ligado e politica que so autoriza o
 * CloudFront. A URL direta do S3 — que e o que o multer-s3 devolve em
 * `file.location` — responde 403 para o cliente final. Quem serve a imagem e a
 * distribuicao, e e a URL dela que vai para Product.img.
 */

/**
 * Codifica cada segmento do caminho, preservando as barras.
 *
 * A chave e montada com o `originalname` do arquivo que o lojista enviou, e
 * nome com espaco ou acento e o caso comum, nao a excecao. `encodeURIComponent`
 * sobre a chave inteira escaparia tambem as barras e destruiria a hierarquia;
 * por isso o split.
 */
function codificarCaminho(chave: string): string {
  return chave.split("/").map(encodeURIComponent).join("/");
}

export function urlPublicaDaImagem(chave: string): string {
  const base = process.env.CLOUDFRONT_IMAGENS_URL;

  // Falha alto de proposito. Uma URL montada sem dominio produziria imagem
  // quebrada na vitrine sem erro em log nenhum — o pior tipo de defeito,
  // porque quem descobre e o cliente.
  if (!base) {
    throw new Error(
      "CLOUDFRONT_IMAGENS_URL nao configurada. Sem ela nao ha como montar a " +
        "URL publica da imagem, e o bucket e privado."
    );
  }

  return `${base.replace(/\/+$/, "")}/${codificarCaminho(chave)}`;
}
