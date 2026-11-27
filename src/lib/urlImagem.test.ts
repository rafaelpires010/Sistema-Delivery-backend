import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { urlPublicaDaImagem } from "./urlImagem";

const ORIGINAL = process.env.CLOUDFRONT_IMAGENS_URL;

beforeEach(() => {
  process.env.CLOUDFRONT_IMAGENS_URL = "https://dcbqk6b7xol50.cloudfront.net";
});

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.CLOUDFRONT_IMAGENS_URL;
  else process.env.CLOUDFRONT_IMAGENS_URL = ORIGINAL;
});

describe("urlPublicaDaImagem", () => {
  it("monta a url do CloudFront a partir da chave do objeto", () => {
    // O bucket e privado: a URL direta do S3 devolve 403 para o cliente. Quem
    // serve a imagem e o CloudFront, e e a URL dele que vai para Product.img.
    const url = urlPublicaDaImagem("tenants/jamal-buurger/imagens/123-pizza.jpg");

    expect(url).toBe(
      "https://dcbqk6b7xol50.cloudfront.net/tenants/jamal-buurger/imagens/123-pizza.jpg"
    );
  });

  it("nao duplica a barra quando a base termina com barra", () => {
    process.env.CLOUDFRONT_IMAGENS_URL = "https://dcbqk6b7xol50.cloudfront.net/";

    const url = urlPublicaDaImagem("tenants/loja/imagens/foto.jpg");

    expect(url).toBe("https://dcbqk6b7xol50.cloudfront.net/tenants/loja/imagens/foto.jpg");
  });

  it("codifica espaco e acento no nome do arquivo", () => {
    // A chave vem do originalname que o lojista enviou, e nome de arquivo com
    // espaco e acento e o caso comum. Sem codificar, a URL quebra no navegador.
    const url = urlPublicaDaImagem("tenants/loja/imagens/1-Pizza Calabresa ç.jpg");

    expect(url).toBe(
      "https://dcbqk6b7xol50.cloudfront.net/tenants/loja/imagens/1-Pizza%20Calabresa%20%C3%A7.jpg"
    );
  });

  it("preserva as barras da chave, que sao a hierarquia do caminho", () => {
    const url = urlPublicaDaImagem("a/b/c.jpg");

    expect(url).toBe("https://dcbqk6b7xol50.cloudfront.net/a/b/c.jpg");
  });

  it("sem a variavel configurada, falha alto em vez de gerar url quebrada", () => {
    // Uma URL montada sem dominio geraria imagem quebrada na vitrine sem erro
    // em log nenhum. Melhor estourar no deploy do que descobrir pelo cliente.
    delete process.env.CLOUDFRONT_IMAGENS_URL;

    expect(() => urlPublicaDaImagem("tenants/loja/imagens/foto.jpg")).toThrow(
      /CLOUDFRONT_IMAGENS_URL/
    );
  });
});
