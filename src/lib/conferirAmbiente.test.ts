import { describe, it, expect } from "vitest";
import { faltandoNoAmbiente, relatorioDoAmbiente } from "./conferirAmbiente";

/**
 * A checagem que teria evitado uma queda de produção.
 *
 * `CLOUDFRONT_IMAGENS_URL` ficou de fora do .env da VPS. O servidor subiu,
 * serviu o cardápio por horas, e morreu na primeira tentativa de cadastrar
 * produto com foto — o único momento em que ela é lida. No navegador o
 * sintoma foi "bloqueado por CORS", porque é isso que se vê quando a conexão
 * cai no meio da requisição.
 */

const COMPLETO: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgresql://x",
  DEFAULT_TOKEN: "segredo",
  AWS_REGION: "us-east-1",
  AWS_ACCESS_KEY_ID: "AKIA",
  AWS_SECRET_ACCESS_KEY: "secreta",
  S3_BUCKET_NAME: "bevon",
  CLOUDFRONT_IMAGENS_URL: "https://d123.cloudfront.net",
  RESEND_API_KEY: "re_123",
};

describe("faltandoNoAmbiente", () => {
  it("ambiente completo não acusa nada", () => {
    expect(faltandoNoAmbiente(COMPLETO)).toEqual([]);
  });

  it("pega a variável que derrubou a produção", () => {
    const { CLOUDFRONT_IMAGENS_URL, ...semCdn } = COMPLETO;
    expect(faltandoNoAmbiente(semCdn).map((e) => e.nome)).toEqual([
      "CLOUDFRONT_IMAGENS_URL",
    ]);
  });

  it("variável VAZIA conta como ausente: é o estado de quem copiou o modelo", () => {
    expect(
      faltandoNoAmbiente({ ...COMPLETO, S3_BUCKET_NAME: "" }).map((e) => e.nome)
    ).toEqual(["S3_BUCKET_NAME"]);
  });

  it("só espaços também conta como ausente", () => {
    expect(
      faltandoNoAmbiente({ ...COMPLETO, RESEND_API_KEY: "   " }).map((e) => e.nome)
    ).toEqual(["RESEND_API_KEY"]);
  });

  it("acusa TODAS de uma vez: descobrir uma por deploy custa caro", () => {
    expect(faltandoNoAmbiente({}).length).toBeGreaterThanOrEqual(8);
  });

  it("o iFood NÃO é obrigatório: sem ele o worker não sobe e a loja roda igual", () => {
    const comIfoodVazio = {
      ...COMPLETO,
      IFOOD_CLIENT_ID: "",
      IFOOD_CLIENT_SECRET: "",
    };
    expect(faltandoNoAmbiente(comIfoodVazio)).toEqual([]);
  });
});

describe("relatorioDoAmbiente", () => {
  it("diz o NOME da variável, que é o que faltou no log original", () => {
    const { CLOUDFRONT_IMAGENS_URL, ...semCdn } = COMPLETO;
    const texto = relatorioDoAmbiente(faltandoNoAmbiente(semCdn));
    expect(texto).toContain("CLOUDFRONT_IMAGENS_URL");
    // E o porquê, senão quem lê não sabe o que preencher.
    expect(texto).toContain("bucket é privado");
    expect(texto).toContain(".env.producao.example");
  });
});
