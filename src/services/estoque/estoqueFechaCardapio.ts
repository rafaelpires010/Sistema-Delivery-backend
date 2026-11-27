import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * A falta de insumo tira o produto da vitrine?
 *
 * `Product.disponivel` continua sendo calculado em toda movimentação: ele é o
 * FATO — "dá para montar uma unidade com o que está no saldo". Este módulo
 * responde outra pergunta: esse fato deve ter CONSEQUÊNCIA no cardápio?
 *
 * As duas coisas têm confiabilidade diferente, e essa é a razão de existirem
 * separadas. O saldo é contabilidade: a contagem é semanal, a baixa do que
 * caiu no chão ninguém lança, o insumo recém-cadastrado nasce em zero. O
 * cardápio é comercial e vale agora. Quando o saldo fecha a vitrine sozinho,
 * um sinal que erra devagar vira um prejuízo que acontece na hora — loja
 * aberta, carne na chapa, site sem nada para vender.
 *
 * Então quem decide é o lojista, por loja. Para quem mantém o estoque em dia,
 * bloquear é proteção: evita o pedido que a cozinha não entrega. Para quem usa
 * o estoque como custo e não como semáforo, bloquear é só perder venda.
 */

type ClientePrisma = PrismaClient | Prisma.TransactionClient;

/** O que basta saber de um produto para decidir se ele vai à vitrine. */
export type ProdutoVendavel = { ativo: boolean; disponivel: boolean };

/**
 * Lê a política da loja. `true` (o default da coluna) preserva o
 * comportamento antigo: sem insumo, fora do cardápio.
 */
export async function estoqueFechaCardapio(
  prisma: ClientePrisma,
  tenantId: number
): Promise<boolean> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { estoqueFechaCardapio: true },
  });

  // Tenant inexistente não é caso de "libera tudo": quem chama já validou o
  // slug, e errar para o lado permissivo publicaria cardápio de ninguém.
  return tenant?.estoqueFechaCardapio ?? true;
}

/**
 * `ativo` é a intenção do lojista e vale sempre. `disponivel` só entra na
 * conta quando a loja deixou o estoque mandar no cardápio.
 */
export function vendavelAgora(produto: ProdutoVendavel, fecha: boolean): boolean {
  return produto.ativo && (!fecha || produto.disponivel);
}

/**
 * O mesmo critério como filtro de consulta, para o banco não trazer o que a
 * vitrine descartaria depois. Espalhado por `where` de produto e de opção:
 * `{ ativo: true, ...filtroDeEstoque(fecha) }`.
 */
export function filtroDeEstoque(fecha: boolean): { disponivel?: true } {
  return fecha ? { disponivel: true } : {};
}
