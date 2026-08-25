import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";

export type Divergencia = {
  insumoId: number;
  nome: string;
  saldo: string;
  razao: string;
};

/** Formato bruto devolvido pelo `$queryRaw` — numeric chega como Decimal
 * (verificado empiricamente, mesmo padrão usado em aplicarMovimentos). */
type LinhaDivergencia = {
  insumoId: number;
  nome: string;
  saldo: Prisma.Decimal;
  razao: Prisma.Decimal;
};

/**
 * A invariante do sistema: a soma do razão precisa explicar o saldo.
 *
 * Comparação exata, sem tolerância — só possível porque as colunas são
 * numeric (Decimal), não double. Com Float seria necessário um epsilon,
 * e uma divergência real menor que o epsilon passaria despercebida.
 *
 * Retorna a lista de divergências. Lista vazia = estoque íntegro.
 * NUNCA corrige automaticamente: sobrescrever o saldo apagaria a
 * evidência do bug e faria o sistema voltar a parecer certo enquanto
 * continua errando. A correção é decisão humana e entra no razão como
 * AJUSTE_INVENTARIO.
 */
export async function reconciliar(tenantId: number): Promise<Divergencia[]> {
  const linhas = await prisma.$queryRaw<LinhaDivergencia[]>`
    SELECT s."insumoId"                    AS "insumoId",
           i.nome                          AS nome,
           s.quantidade                    AS saldo,
           COALESCE(SUM(m.quantidade), 0)  AS razao
    FROM "Stock" s
    JOIN "Insumo" i ON i.id = s."insumoId"
    LEFT JOIN "StockMovement" m ON m."insumoId" = s."insumoId"
    WHERE s."tenantId" = ${tenantId}
    GROUP BY s."insumoId", i.nome, s.quantidade
    HAVING s.quantidade <> COALESCE(SUM(m.quantidade), 0)
  `;

  // Serializa Decimal como string aqui, não em SQL: um cast ::text em
  // numeric(18,6) preserva a escala ("999.000000"), enquanto
  // Decimal#toString() normaliza para a representação mínima ("999") —
  // mesma convenção usada no resto do subsistema (nunca Number()).
  return linhas.map((l) => ({
    insumoId: l.insumoId,
    nome: l.nome,
    saldo: new Prisma.Decimal(l.saldo).toString(),
    razao: new Prisma.Decimal(l.razao).toString(),
  }));
}
