import { Prisma } from "@prisma/client";
import type { CartItemLike, FichaResolvida, ItemConsumo } from "./types";

/**
 * Achata o carrinho em produtos consumidos. Um adicional é um Product
 * como qualquer outro — e é consumido tantas vezes quanto o item que o
 * carrega: 2 pizzas com bacon extra consomem 2 porções de bacon.
 *
 * Aceita duas formas de dizer "duas unidades da opção": repetir o id
 * (`[{X}, {X}]`, como o balcão faz) ou informar
 * `{ product: {X}, quantidade: 2 }`. `quantidade` ausente vale 1.
 *
 * As duas dão SOMAS iguais para X, não arrays iguais: a primeira devolve duas
 * entradas de 1, a segunda uma de 2. Quem soma é o `explodirFicha`, que agrega
 * por insumo. Cada entrada de opção sai como `item.qt * quantidade` — não é o
 * consumo final, que ainda passa pela ficha.
 */
export function consumoDoCarrinho(cart: CartItemLike[]): ItemConsumo[] {
  const out: ItemConsumo[] = [];
  for (const item of cart) {
    out.push({ productId: item.product.id, quantidade: item.qt });
    for (const c of item.product.selectedComplements ?? []) {
      out.push({ productId: c.product.id, quantidade: item.qt * (c.quantidade ?? 1) });
    }
  }
  return out;
}

/**
 * Converte produtos vendidos em consumo de insumo.
 *
 * Explosão de UM nível: a ficha de um produto lista insumos, e para aí.
 * Não desce recursivamente até a folha — vender pizza consome "massa",
 * não farinha. A ficha da massa pertence ao evento de PRODUCAO.
 *
 * Agrega antes de retornar: dois produtos que usam o mesmo insumo viram
 * uma entrada só no mapa. Isso é o que permite ao chamador escrever um
 * único movimento por insumo, sem que o segundo write precise enxergar
 * o saldo deixado pelo primeiro.
 */
export function explodirFicha(
  itens: ItemConsumo[],
  fichas: Map<number, FichaResolvida>
): Map<number, Prisma.Decimal> {
  const consumo = new Map<number, Prisma.Decimal>();

  for (const item of itens) {
    const ficha = fichas.get(item.productId);
    if (!ficha) continue; // produto sem ficha não movimenta estoque

    for (const linha of ficha.itens) {
      const total = linha.quantidade.mul(item.quantidade);
      const atual = consumo.get(linha.insumoId);
      consumo.set(linha.insumoId, atual ? atual.add(total) : total);
    }
  }

  return consumo;
}
