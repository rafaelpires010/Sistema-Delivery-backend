import { Prisma } from "@prisma/client";

export type ItemConsumo = {
  productId: number;
  quantidade: number;
};

export type FichaResolvida = {
  productId: number;
  itens: { insumoId: number; quantidade: Prisma.Decimal }[];
};

/**
 * Forma mínima de um item de carrinho que interessa ao estoque.
 * Espelha a `CartItem` de orderController.ts sem acoplar a ela.
 */
export type CartItemLike = {
  product: {
    id: number;
    selectedComplements?: { product: { id: number }; quantidade?: number }[];
  };
  qt: number;
};
