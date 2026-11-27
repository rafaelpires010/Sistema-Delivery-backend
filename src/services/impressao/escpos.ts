import type { LinhaDaNota } from "./notaDoPedido";

/**
 * A nota virando bytes de impressora termica (ESC/POS).
 *
 * ESC/POS e a lingua que praticamente toda termica de cupom entende — Epson,
 * Elgin, Bematech, Daruma, as genericas. Sao poucos comandos: ligar, escolher
 * a pagina de codigo, ligar e desligar o negrito, avancar papel e cortar.
 *
 * SEM ACENTO, DE PROPOSITO. Cada impressora traz uma tabela de caracteres
 * diferente, e "Porção" numa tabela errada sai "Porþÿo" — pior que sem
 * acento. "Porcao" sai igual em todas. A tela continua com os acentos; quem
 * perde e so o papel, que ninguem guarda.
 */

const ESC = 0x1b;
const GS = 0x1d;

/** Liga a impressora e limpa o que sobrou do trabalho anterior. */
const INICIO = Buffer.from([ESC, 0x40]);

/** Tabela de caracteres PC437, a que toda termica tem. */
const TABELA = Buffer.from([ESC, 0x74, 0x00]);

const NEGRITO_LIGA = Buffer.from([ESC, 0x45, 0x01]);
const NEGRITO_DESLIGA = Buffer.from([ESC, 0x45, 0x00]);

/**
 * Avanca o papel e corta.
 *
 * SAO DOIS COMANDOS, E NAO UM, DE PROPOSITO. `GS V B n` ("avanca e corta")
 * e elegante e NAO e entendido por boa parte das termicas baratas — nelas o
 * papel simplesmente nao corta, sem erro nenhum. O par que todas entendem e
 * avancar com quebras de linha e depois cortar com `GS V 0`.
 *
 * O avanco nao e enfeite: a lamina fica uns 2cm acima da cabeca de
 * impressao. Sem ele, o corte cai no meio das ultimas linhas da nota.
 */
const AVANCO_ANTES_DO_CORTE = Buffer.from([0x0a, 0x0a, 0x0a, 0x0a, 0x0a]);

/** Corte total. `GS V 1` corta parcial, deixando o papel preso por um fio. */
const CORTE = Buffer.concat([AVANCO_ANTES_DO_CORTE, Buffer.from([GS, 0x56, 0x00])]);

const QUEBRA = Buffer.from([0x0a]);

/**
 * Tira acento e o que a termica nao imprime.
 *
 * `NFD` separa a letra do acento, e a faixa `\u0300-\u036f` sao os acentos
 * soltos. O que sobrar fora do ASCII imprimivel vira "?" — um caractere
 * errado e menos confuso que um byte que desliga a impressora no meio da
 * nota (ha termica que trata byte alto como comando).
 */
export function semAcento(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e\n]/g, "?");
}

/** A nota inteira em bytes, pronta para ir pelo fio. */
export function bytesDaNota(linhas: LinhaDaNota[]): Buffer {
  const partes: Buffer[] = [INICIO, TABELA];

  for (const linha of linhas) {
    if (linha.forte) partes.push(NEGRITO_LIGA);
    partes.push(Buffer.from(semAcento(linha.texto), "ascii"));
    if (linha.forte) partes.push(NEGRITO_DESLIGA);
    partes.push(QUEBRA);
  }

  partes.push(CORTE);
  return Buffer.concat(partes);
}

/**
 * Varias vias do mesmo papel, uma depois da outra — cada uma com seu corte.
 * Duas vias e o caso de quem tem a cozinha num canto e entrega a nota ao
 * cliente no outro.
 */
export function bytesDeVarias(linhas: LinhaDaNota[], vias: number): Buffer {
  const quantas = Math.max(1, Math.min(5, Math.trunc(vias) || 1));
  return Buffer.concat(Array.from({ length: quantas }, () => bytesDaNota(linhas)));
}
