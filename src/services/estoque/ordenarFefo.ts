import { Prisma } from "@prisma/client";

export type LoteConsumivel = {
  id: number;
  quantidade: Prisma.Decimal;
  custoUnitario: Prisma.Decimal;
  validade: Date | null;
  semOrigem: boolean;
};

/**
 * Ordem de CONSUMO (FEFO — First Expired, First Out): validade crescente,
 * lote sem validade por último, empate decidido pelo id menor.
 *
 * ATENÇÃO: esta NÃO é a ordem de TRAVA. As duas são diferentes de propósito.
 * Travar por validade permitiria deadlock (transação A segura o lote 7 e quer
 * o 3, B segura o 3 e quer o 7). O chamador trava TODOS os lotes do insumo em
 * ordem de `id` e só depois reordena aqui, em memória, sem adquirir trava nova.
 *
 * Lote com quantidade <= 0 é descartado: não há o que consumir dele. Isso
 * inclui o lote virtual quando negativo — mas não quando positivo, caso em que
 * ele participa normalmente e, por ter validade nula, sai por último.
 */
export function ordenarFefo(lotes: LoteConsumivel[]): LoteConsumivel[] {
  return lotes
    .filter((l) => l.quantidade.greaterThan(0))
    .slice()
    .sort((a, b) => {
      if (a.validade && b.validade) {
        const d = a.validade.getTime() - b.validade.getTime();
        if (d !== 0) return d;
      } else if (a.validade && !b.validade) {
        return -1;
      } else if (!a.validade && b.validade) {
        return 1;
      }
      return a.id - b.id;
    });
}
