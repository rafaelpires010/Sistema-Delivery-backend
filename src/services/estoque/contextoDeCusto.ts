import type { TipoInsumo } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import type { FichaDeInsumo, FichaDeProduto } from "./planejarCompra";
import { precoPorInsumo, type PrecoDeReferencia } from "./precoDeReferencia";

/**
 * Tudo que é preciso ter em mãos para custear qualquer coisa de uma loja:
 * as receitas (de produto e de insumo), quem é fabricado e quanto vale cada
 * insumo hoje.
 *
 * Existe para ser UM carregamento só. O Plano de Produção e o custo dos
 * produtos fazem a mesma conta a partir dos mesmos dados; montados em dois
 * lugares, bastaria um deles esquecer de tratar ficha de insumo (ou de
 * marcar o que é PRODUZIDO) para a mesma loja ter dois custos diferentes
 * para o mesmo hambúrguer, dependendo da tela aberta.
 */
export type ContextoDeCusto = {
  fichasDeProduto: Map<number, FichaDeProduto>;
  fichasDeInsumo: Map<number, FichaDeInsumo>;
  /** Insumo fabricado pela casa: a explosão desce para dentro da receita dele. */
  ehProduzido: (insumoId: number) => boolean;
  insumos: Map<
    number,
    { id: number; nome: string; unidadeBase: string; tipo: TipoInsumo }
  >;
  /** Preço de cada insumo COM a origem — compra ou informado. */
  precos: Map<number, PrecoDeReferencia>;
};

export async function carregarContextoDeCusto(
  tenantId: number
): Promise<ContextoDeCusto> {
  const [fichas, insumos, precos] = await Promise.all([
    prisma.fichaTecnica.findMany({
      where: { tenantId },
      include: { itens: true },
    }),
    prisma.insumo.findMany({
      where: { tenantId },
      select: { id: true, nome: true, unidadeBase: true, tipo: true },
    }),
    precoPorInsumo(tenantId),
  ]);

  const fichasDeProduto = new Map<number, FichaDeProduto>();
  const fichasDeInsumo = new Map<number, FichaDeInsumo>();

  for (const f of fichas) {
    const linhas = f.itens.map((i) => ({
      insumoId: i.insumoId,
      quantidade: i.quantidade,
    }));
    // Uma FichaTecnica aponta para um produto OU para um insumo, nunca os
    // dois — a coluna que estiver preenchida diz qual dos dois mapas é o dela.
    if (f.productId !== null) {
      fichasDeProduto.set(f.productId, { productId: f.productId, itens: linhas });
    } else if (f.insumoId !== null) {
      fichasDeInsumo.set(f.insumoId, {
        insumoId: f.insumoId,
        rendimento: f.rendimento,
        itens: linhas,
      });
    }
  }

  const porInsumo = new Map(insumos.map((i) => [i.id, i]));

  return {
    fichasDeProduto,
    fichasDeInsumo,
    ehProduzido: (insumoId: number) =>
      porInsumo.get(insumoId)?.tipo === "PRODUZIDO",
    insumos: porInsumo,
    precos,
  };
}
