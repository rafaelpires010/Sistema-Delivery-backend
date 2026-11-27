import { describe, it, expect } from "vitest";
import {
  precisaSubirImagem,
  montarDataUri,
  resolverTipoDaImagem,
} from "./imagemDoProduto";

const URL_A = "https://cdn.exemplo/tenants/loja/imagens/100-a.jpg";
const URL_B = "https://cdn.exemplo/tenants/loja/imagens/200-b.jpg";

describe("precisaSubirImagem", () => {
  it("produto sem imagem nao tem o que subir", () => {
    expect(precisaSubirImagem({ img: null, ifoodImagePath: null, ifoodImagemOrigem: null })).toBe(false);
  });

  it("imagem nunca enviada precisa subir", () => {
    expect(precisaSubirImagem({ img: URL_A, ifoodImagePath: null, ifoodImagemOrigem: null })).toBe(true);
  });

  it("mesma imagem ja enviada nao sobe de novo", () => {
    // Sem esta guarda, cada sincronizacao reenviaria a mesma foto e
    // acumularia copias no CDN do iFood, cobradas e nunca usadas.
    expect(
      precisaSubirImagem({ img: URL_A, ifoodImagePath: "loja/123_abc.jpg", ifoodImagemOrigem: URL_A })
    ).toBe(false);
  });

  it("imagem trocada no painel precisa subir de novo", () => {
    // A chave carrega o instante do upload, entao trocar a foto muda a URL.
    // Sem comparar a origem, a foto nova nunca chegaria ao iFood.
    expect(
      precisaSubirImagem({ img: URL_B, ifoodImagePath: "loja/123_abc.jpg", ifoodImagemOrigem: URL_A })
    ).toBe(true);
  });

  it("caminho gravado sem origem conhecida sobe de novo", () => {
    // Estado de base antiga: nao da para saber se corresponde a imagem atual,
    // e reenviar e mais seguro que exibir a foto errada na loja.
    expect(
      precisaSubirImagem({ img: URL_A, ifoodImagePath: "loja/123_abc.jpg", ifoodImagemOrigem: null })
    ).toBe(true);
  });
});

describe("montarDataUri", () => {
  it("monta o data URI que a API exige", () => {
    // Verificado contra a API: base64 puro e recusado com "NotABase64".
    // O prefixo data:<tipo>;base64, e obrigatorio.
    const uri = montarDataUri("image/png", Buffer.from("abc"));

    expect(uri).toBe("data:image/png;base64,YWJj");
  });

  it("sem tipo conhecido assume octet-stream em vez de inventar", () => {
    const uri = montarDataUri(undefined, Buffer.from("abc"));

    expect(uri.startsWith("data:application/octet-stream;base64,")).toBe(true);
  });

  it("descarta parametros do content-type", () => {
    // "image/jpeg; charset=binary" quebraria o cabecalho do data URI.
    const uri = montarDataUri("image/jpeg; charset=binary", Buffer.from("abc"));

    expect(uri).toBe("data:image/jpeg;base64,YWJj");
  });
});

describe("resolverTipoDaImagem", () => {
  it("usa o content-type quando ele ja e de imagem", () => {
    expect(resolverTipoDaImagem("image/jpeg", "https://cdn/x.png")).toBe("image/jpeg");
  });

  it("infere pela extensao quando o servidor manda octet-stream", () => {
    // O multer-s3 nao define o tipo, entao tudo que subiu ate agora e servido
    // como application/octet-stream. O iFood recusa o data URI com esse tipo,
    // e a mensagem ("NotABase64") nao diz qual e o problema real.
    expect(resolverTipoDaImagem("application/octet-stream", "https://cdn/foto.png")).toBe("image/png");
  });

  it("reconhece jpg e jpeg como o mesmo tipo", () => {
    expect(resolverTipoDaImagem(undefined, "https://cdn/a.jpg")).toBe("image/jpeg");
    expect(resolverTipoDaImagem(undefined, "https://cdn/a.jpeg")).toBe("image/jpeg");
  });

  it("ignora a query string ao olhar a extensao", () => {
    expect(resolverTipoDaImagem(undefined, "https://cdn/a.webp?v=2")).toBe("image/webp");
  });

  it("nao se engana com ponto no meio do caminho", () => {
    expect(resolverTipoDaImagem(undefined, "https://cdn/v1.2/pasta/foto.png")).toBe("image/png");
  });

  it("extensao desconhecida devolve null em vez de chutar", () => {
    // Chutar image/png para um arquivo que nao e PNG faria o iFood aceitar um
    // binario invalido e a loja exibir imagem quebrada.
    expect(resolverTipoDaImagem(undefined, "https://cdn/arquivo.xyz")).toBeNull();
  });
});
