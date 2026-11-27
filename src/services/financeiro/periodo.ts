/**
 * Datas do financeiro, como TEXTO "AAAA-MM-DD".
 *
 * POR QUE TEXTO E NAO `Date`
 *
 * Um caixa responde por DIA, e `Date` é um instante. As duas coisas só
 * coincidem se ninguém escorregar no fuso — e todo mundo escorrega. Pedido
 * das 22h de São Paulo é 01h do dia SEGUINTE em UTC: somado pela data do
 * instante, o faturamento de sábado aparece no domingo, e o fechamento do
 * mês muda conforme o servidor.
 *
 * Aqui o dia vira string uma vez, na borda, e toda a conta acontece sobre
 * strings — que não têm fuso, não têm hora e comparam por ordem alfabética
 * exatamente como comparam por calendário.
 */

/** Um dia do calendário, "AAAA-MM-DD". */
export type DiaISO = string;

/**
 * Fuso do caixa: Brasil (UTC-3), fixo.
 *
 * O horário de verão acabou em 2019 e não há previsão de volta, então o
 * offset fixo vale para tudo que este sistema registra. Se voltar, esta
 * constante é o único lugar a mexer — e o teste que fixa 22h vira o aviso.
 */
const OFFSET_HORAS = -3;

function doisDigitos(n: number): string {
  return String(n).padStart(2, "0");
}

function deUTC(d: Date): DiaISO {
  return `${d.getUTCFullYear()}-${doisDigitos(d.getUTCMonth() + 1)}-${doisDigitos(
    d.getUTCDate()
  )}`;
}

/**
 * O dia de caixa de um INSTANTE (`DateTime` do banco: pedido, movimento).
 *
 * Desloca para o fuso da loja antes de cortar a hora. É o que faz a venda
 * das 22h pertencer ao dia em que ela aconteceu no balcão.
 */
export function diaDoCaixa(momento: Date): DiaISO {
  return deUTC(new Date(momento.getTime() + OFFSET_HORAS * 3600_000));
}

/**
 * O dia de uma coluna `@db.Date` (vencimento, pagoEm, competencia).
 *
 * NÃO desloca fuso: uma coluna DATE não tem hora, e o Prisma a entrega como
 * meia-noite UTC. Aplicar o offset aqui jogaria todo vencimento um dia para
 * trás — o erro clássico, e silencioso, de misturar as duas conversões.
 */
export function diaDeData(d: Date): DiaISO {
  return deUTC(d);
}

/** De volta para `Date` na meia-noite UTC, que é como `@db.Date` grava. */
export function dataDoDia(dia: DiaISO): Date {
  return new Date(`${dia}T00:00:00.000Z`);
}

/**
 * O INSTANTE que representa um dia num carimbo de `DateTime`.
 *
 * Meio-dia UTC, nao meia-noite, e a escolha e deliberada: `diaDoCaixa`
 * desloca o instante em -3h antes de cortar a hora, e meia-noite UTC do dia
 * 16 deslocada vira 21h do dia 15 — a compra de segunda apareceria no caixa
 * de domingo. Meio-dia sobra folga de doze horas para qualquer lado, entao o
 * dia sobrevive ao deslocamento com qualquer fuso do Brasil.
 *
 * Usado quando um fato DATADO precisa virar carimbo de instante, como a
 * compra registrada com atraso (ver aplicarMovimentos, `quando`).
 */
export function instanteDoDia(dia: DiaISO): Date {
  return new Date(`${dia}T12:00:00.000Z`);
}

/** Hoje, no fuso da loja. */
export function hoje(agora: Date = new Date()): DiaISO {
  return diaDoCaixa(agora);
}

export function somarDias(dia: DiaISO, n: number): DiaISO {
  const d = dataDoDia(dia);
  d.setUTCDate(d.getUTCDate() + n);
  return deUTC(d);
}

/** O dia 1 do mês a que o dia pertence — a "competência". */
export function primeiroDoMes(dia: DiaISO): DiaISO {
  return `${dia.slice(0, 7)}-01`;
}

/** Quantos dias tem o mês do dia informado. */
export function diasNoMes(dia: DiaISO): number {
  const [ano, mes] = dia.split("-").map(Number);
  // Dia 0 do mês seguinte é o último dia deste.
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

export function ultimoDoMes(dia: DiaISO): DiaISO {
  return `${dia.slice(0, 7)}-${doisDigitos(diasNoMes(dia))}`;
}

/** O mês seguinte, sempre no dia 1. */
export function proximoMes(dia: DiaISO): DiaISO {
  const [ano, mes] = dia.split("-").map(Number);
  return mes === 12 ? `${ano + 1}-01-01` : `${ano}-${doisDigitos(mes + 1)}-01`;
}

/**
 * Todo dia do intervalo, inclusive nas duas pontas.
 *
 * Intervalo invertido devolve lista vazia em vez de laço infinito: quem
 * chama pode ter recebido as datas de uma query string trocada.
 */
export function diasEntre(de: DiaISO, ate: DiaISO): DiaISO[] {
  if (de > ate) return [];
  const dias: DiaISO[] = [];
  for (let d = de; d <= ate; d = somarDias(d, 1)) dias.push(d);
  return dias;
}

/** Cada mês tocado pelo intervalo, representado pelo seu dia 1. */
export function mesesEntre(de: DiaISO, ate: DiaISO): DiaISO[] {
  if (de > ate) return [];
  const meses: DiaISO[] = [];
  for (let m = primeiroDoMes(de); m <= ate; m = proximoMes(m)) meses.push(m);
  return meses;
}

/** Um dia bem formado E existente — "2026-02-31" não passa. */
export function ehDiaValido(valor: unknown): valor is DiaISO {
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  // `new Date("2026-02-31")` vira 3 de março em silêncio. A ida e volta
  // flagra isso: só sobrevive o dia que de fato existe.
  const d = new Date(`${valor}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && deUTC(d) === valor;
}
