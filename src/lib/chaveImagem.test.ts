import { describe, it, expect } from "vitest";
import { montarChaveDaImagem } from "./chaveImagem";

describe("montarChaveDaImagem", () => {
  it("guarda a imagem sob o slug da loja", () => {
    const chave = montarChaveDaImagem("jamal-buurger", "pizza.jpg", 1790123079524);

    expect(chave).toBe("tenants/jamal-buurger/imagens/1790123079524-pizza.jpg");
  });

  it("prefixa com o instante para dois arquivos de mesmo nome nao colidirem", () => {
    const a = montarChaveDaImagem("loja", "foto.jpg", 1000);
    const b = montarChaveDaImagem("loja", "foto.jpg", 2000);

    expect(a).not.toBe(b);
  });

  it("sem slug, usa uma pasta nomeada em vez de gravar a palavra undefined", () => {
    // A rota de criacao de loja roda ANTES da loja existir, entao nao tem
    // :tenantSlug na URL. Sem tratamento, a chave virava
    // "tenants/undefined/imagens/..." e toda loja nova jogava o logo no mesmo
    // balaio, sem como saber de quem e cada arquivo.
    const chave = montarChaveDaImagem(undefined, "logo.png", 1000);

    expect(chave).toBe("tenants/sem-loja/imagens/1000-logo.png");
    expect(chave).not.toContain("undefined");
  });

  it("aceita o slug vindo do corpo quando nao esta na rota", () => {
    const chave = montarChaveDaImagem("loja-nova", "logo.png", 1000);

    expect(chave).toBe("tenants/loja-nova/imagens/1000-logo.png");
  });

  it("nao deixa o nome do arquivo escapar da pasta da loja", () => {
    // originalname vem do cliente. Sem limpar, um nome como "../../outro/x.jpg"
    // gravaria dentro do prefixo de OUTRA loja — e a politica IAM permite todo
    // o tenants/*, entao o S3 nao barraria.
    const chave = montarChaveDaImagem("loja", "../../outra-loja/invasor.jpg", 1000);

    expect(chave).toBe("tenants/loja/imagens/1000-invasor.jpg");
    expect(chave).not.toContain("..");
  });
});
