/**
 * Monta a chave do objeto no S3 para uma imagem enviada pelo painel.
 *
 * Separada do middleware para poder ser testada: a funcao original vivia dentro
 * da configuracao do multer-s3, onde nenhum teste alcancava — e ela tinha dois
 * defeitos que so apareceriam em producao.
 */

/** Pasta usada quando a loja ainda nao existe (criacao de tenant). */
const SEM_LOJA = "sem-loja";

/**
 * Fica so com o nome do arquivo, descartando qualquer caminho.
 *
 * `originalname` vem do cliente e nao e confiavel. Um nome como
 * "../../outra-loja/x.jpg" gravaria dentro do prefixo de OUTRA loja, e a
 * politica IAM do app permite todo o `tenants/*` — o S3 nao barraria.
 */
function apenasNomeDoArquivo(nome: string): string {
  // Barra e contrabarra: o nome pode vir de um cliente Windows.
  const partes = nome.split("/").flatMap((p) => p.split("\\"));
  const ultimo = partes[partes.length - 1];
  // Tira pontos iniciais para que "..", "." ou ".oculto" nao virem o nome todo.
  return ultimo.replace(/^\.+/, "") || "arquivo";
}

export function montarChaveDaImagem(
  tenantSlug: string | undefined,
  originalname: string,
  agora: number
): string {
  // Sem o slug a chave virava "tenants/undefined/imagens/...": toda loja nova
  // jogava o logo no mesmo balaio, sem como saber de quem era cada arquivo.
  const loja = tenantSlug || SEM_LOJA;
  return `tenants/${loja}/imagens/${agora}-${apenasNomeDoArquivo(originalname)}`;
}
