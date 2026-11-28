/**
 * As variáveis sem as quais o servidor não deve nem subir.
 *
 * POR QUE ISTO EXISTE
 *
 * `CLOUDFRONT_IMAGENS_URL` ficou de fora do .env da VPS. O servidor subiu
 * normalmente, respondeu por horas, serviu o cardápio inteiro — e morreu na
 * primeira vez que alguém tentou cadastrar um produto com foto, porque é só
 * aí que `urlPublicaDaImagem` é chamada. No painel o erro apareceu como
 * "bloqueado por CORS", que é o que o navegador diz quando a conexão cai no
 * meio: nada no sintoma apontava para uma variável de ambiente.
 *
 * Validar na partida troca esse defeito por outro muito melhor: o container
 * não sobe, o deploy falha na hora, e a mensagem diz o nome da variável.
 * Falha cedo, perto da causa, com quem pode consertar olhando.
 *
 * O CRITÉRIO PARA ENTRAR NESTA LISTA é que a ausência quebre algo que não dá
 * para contornar em produção. O iFood fica de fora de propósito: sem as
 * credenciais o worker não inicia e o resto da loja roda igual — isso é uma
 * integração desligada, não uma instalação quebrada.
 */

type Exigida = { nome: string; porque: string };

const EXIGIDAS: Exigida[] = [
  { nome: "DATABASE_URL", porque: "sem banco não há o que servir" },
  {
    nome: "DEFAULT_TOKEN",
    porque: "é o segredo que assina os JWT do painel",
  },
  {
    nome: "AWS_REGION",
    porque: "o cliente do S3 é construído na importação e morre sem ela",
  },
  { nome: "AWS_ACCESS_KEY_ID", porque: "idem" },
  { nome: "AWS_SECRET_ACCESS_KEY", porque: "idem" },
  { nome: "S3_BUCKET_NAME", porque: "idem" },
  {
    nome: "CLOUDFRONT_IMAGENS_URL",
    porque:
      "o bucket é privado; sem ela não há como montar a URL de uma imagem nova, " +
      "e o cadastro de produto com foto falha",
  },
  {
    nome: "RESEND_API_KEY",
    porque: "o cliente de e-mail é construído na importação e morre sem ela",
  },
];

/**
 * Devolve as que faltam, em vez de lançar: assim dá para testar sem mexer em
 * `process.env` global nem capturar saída de processo.
 */
export function faltandoNoAmbiente(
  ambiente: NodeJS.ProcessEnv = process.env
): Exigida[] {
  // Variável presente e vazia conta como ausente. No .env isso é o estado
  // normal de quem copiou o modelo e não preencheu — é o caso comum, não a
  // exceção.
  return EXIGIDAS.filter((e) => !String(ambiente[e.nome] ?? "").trim());
}

/** Mensagem de uma linha por variável, com o nome primeiro. */
export function relatorioDoAmbiente(faltando: Exigida[]): string {
  return [
    "Faltam variáveis de ambiente obrigatórias:",
    ...faltando.map((e) => `  - ${e.nome}: ${e.porque}`),
    "",
    "Preencha no .env do servidor e suba de novo. Ver .env.producao.example.",
  ].join("\n");
}

/**
 * Chamado uma vez, na partida. Sai com código 1 — em container isso é um
 * deploy que falha visivelmente, não um servidor que atende pela metade.
 */
export function conferirAmbiente(): void {
  const faltando = faltandoNoAmbiente();
  if (faltando.length === 0) return;

  console.error(relatorioDoAmbiente(faltando));
  process.exit(1);
}
