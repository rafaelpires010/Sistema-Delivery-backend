import { prisma } from "../../lib/prisma";
import type { PedidoParaNota } from "./notaDoPedido";

/**
 * Le do banco tudo que a nota precisa, de um pedido so.
 *
 * O PEDIDO E A FONTE, NAO A TELA. A nota impressa sai do que foi GRAVADO:
 * preco, opcoes e troco como o servidor decidiu. Montar a nota a partir do
 * que o tablet lembrava abriria a porta para imprimir um preco que o banco
 * nao tem — e e no papel que o cliente confere.
 */

const SELECAO = {
  id: true,
  origem: true,
  dataHora_order: true,
  observacao: true,
  troco: true,
  preco: true,
  subtotal: true,
  shippingPrice: true,
  is_retirada: true,
  formaPagamento: { select: { nome: true } },
  user: { select: { nome: true, telefone: true } },
  order_user: { select: { nome: true, telefone: true } },
  orderAddress: {
    select: {
      rua: true,
      numero: true,
      bairro: true,
      cidade: true,
      estado: true,
      complemento: true,
    },
  },
  products: {
    select: {
      nome_produto: true,
      quantidade: true,
      preco_produto: true,
      complements: {
        select: { precoNoGrupo: true, product: { select: { nome: true, preco: true } } },
      },
    },
  },
} as const;

function enderecoEmUmaLinha(
  endereco: {
    rua: string;
    numero: string;
    bairro: string;
    cidade: string;
    estado: string;
    complemento: string | null;
  } | null
): string | null {
  if (!endereco) return null;
  return [
    [endereco.rua, endereco.numero].filter(Boolean).join(", "),
    endereco.bairro,
    endereco.complemento,
    [endereco.cidade, endereco.estado].filter(Boolean).join(" - "),
  ]
    .filter(Boolean)
    .join(" | ");
}

export async function carregarPedidoParaNota(
  tenantId: number,
  orderId: number
): Promise<PedidoParaNota | null> {
  const pedido = await prisma.order.findFirst({
    where: { id: orderId, id_tenant: tenantId },
    select: SELECAO,
  });
  if (!pedido) return null;

  // `user` e o cliente cadastrado; `order_user` e quem comprou sem cadastro —
  // inclusive o nome digitado no balcao. A esteira ja le os dois assim.
  const quem = pedido.user ?? pedido.order_user ?? null;

  return {
    id: pedido.id,
    origem: pedido.origem,
    quando: pedido.dataHora_order,
    cliente: quem?.nome ?? null,
    telefone: quem?.telefone || null,
    endereco: enderecoEmUmaLinha(pedido.orderAddress),
    referencia: null,
    retirada: pedido.is_retirada,
    observacao: pedido.observacao,
    formaPagamento: pedido.formaPagamento?.nome ?? null,
    // `troco` guarda o que o cliente entrega; a nota calcula a diferenca.
    recebido: pedido.troco > 0 ? pedido.troco.toFixed(2) : null,
    itens: pedido.products.map((p) => ({
      nome: p.nome_produto,
      quantidade: p.quantidade,
      preco: p.preco_produto.toFixed(2),
      opcoes: p.complements.map((c) => ({
        nome: c.product.nome,
        preco: (c.precoNoGrupo ?? c.product.preco).toFixed(2),
      })),
    })),
    subtotal: pedido.subtotal.toFixed(2),
    entrega: (pedido.shippingPrice ?? 0).toFixed(2),
    total: pedido.preco.toFixed(2),
  };
}
