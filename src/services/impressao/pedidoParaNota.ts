import { prisma } from "../../lib/prisma";
import { opcoesDaLinha, opcoesPorLinha } from "../pedido/opcoesDoPedido";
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
      id: true,
      nome_produto: true,
      quantidade: true,
      preco_produto: true,
      complements: {
        select: { id: true, precoNoGrupo: true, product: { select: { nome: true, preco: true } } },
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

  // A quantidade da opcao vive na tabela nova; a relacao `complements` acima
  // e a SOMBRA legada, usada so quando a nova nao tem nada da linha.
  const novas = await opcoesPorLinha(pedido.products.map((p) => p.id));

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
      // `o.quantidade` e POR UNIDADE do produto; a cozinha le o TOTAL da
      // linha (3 pizzas com 2 bacons cada sao 6 bacons), e o preco impresso
      // e o congelado no fechamento, nao o de hoje.
      opcoes: opcoesDaLinha(novas.get(p.id), p.complements).map((o) => ({
        nome: o.nome,
        quantidade: o.quantidade * p.quantidade,
        preco: o.preco_unitario.toFixed(2),
      })),
    })),
    subtotal: pedido.subtotal.toFixed(2),
    entrega: (pedido.shippingPrice ?? 0).toFixed(2),
    total: pedido.preco.toFixed(2),
  };
}
