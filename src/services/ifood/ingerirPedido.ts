import type { PrismaClient } from "@prisma/client";
import type { PedidoMapeado } from "./mapearPedido";
import { efeitosDoPedido } from "./efeitosDoPedido";
import { carregarFichas } from "../estoque/carregarFichas";
import { explodirFicha } from "../estoque/explodirFicha";
import { aplicarMovimentos } from "../estoque/aplicarMovimentos";

/**
 * Grava um pedido do iFood nas nossas tabelas, uma vez só, e baixa o estoque.
 *
 * A deduplicação é feita pelo índice único em Order.ifoodOrderId, não por uma
 * consulta prévia: o polling pode ser processado por duas execuções em
 * paralelo, e as duas passariam por um "já existe?" antes de qualquer insert.
 * Deixamos o banco decidir e tratamos a violação como "já ingerido".
 *
 * O estoque desce na MESMA transação do pedido, como no canal próprio: gravar
 * o pedido e falhar na baixa deixaria a cozinha produzindo sem insumo
 * descontado, e o saldo mentindo até a próxima contagem física.
 */

export type EntradaIngestao = {
  tenantId: number;
  formaPagamentoId: number;
  ifoodOrderId: string;
  mapeado: PedidoMapeado;
};

export type ResultadoIngestao = {
  criado: boolean;
  orderId: number;
};

/** Código do Prisma para violação de restrição única. */
const VIOLACAO_UNICA = "P2002";

export async function ingerirPedido(
  prisma: PrismaClient,
  entrada: EntradaIngestao
): Promise<ResultadoIngestao> {
  const { mapeado } = entrada;
  const efeitos = efeitosDoPedido({ isTest: mapeado.order.isTest });

  // LEITURAS fora da transação, como no canal próprio: segurar a transação
  // aberta durante I/O é o que faz a transação interativa estourar timeout.
  // Item sem produto local fica de fora — não existe ficha técnica para algo
  // que nunca esteve no nosso cardápio, e isso não pode derrubar o pedido.
  const consumo = efeitos.movimentaEstoque
    ? explodirFicha(
        mapeado.itens
          .filter((i) => i.id_produto !== null)
          .map((i) => ({ productId: i.id_produto!, quantidade: i.quantidade })),
        await carregarFichas(
          entrada.tenantId,
          mapeado.itens
            .filter((i) => i.id_produto !== null)
            .map((i) => i.id_produto!)
        )
      )
    : new Map();

  try {
    const orderId = await prisma.$transaction(
      async (tx) => {
        const criado = await tx.order.create({
          data: {
            id_tenant: entrada.tenantId,
            formaPagamentoId: entrada.formaPagamentoId,
            ifoodOrderId: entrada.ifoodOrderId,
            status: mapeado.order.status,
            origem: mapeado.order.origem,
            isTest: mapeado.order.isTest,
            ifoodDisplayId: mapeado.order.ifoodDisplayId,
            is_retirada: mapeado.order.is_retirada,
            preco: mapeado.order.preco,
            subtotal: mapeado.order.subtotal,
            shippingPrice: mapeado.order.shippingPrice,
            taxaServico: mapeado.order.taxaServico,
            desconto: mapeado.order.desconto,
            // Pedido do iFood é pago pela plataforma; troco é conceito do
            // nosso canal próprio.
            troco: 0,
            // O iFood manda janelas de entrega, não minutos de preparo.
            tempo_estimado: 0,
            products: {
              create: mapeado.itens.map((i) => ({
                nome_produto: i.nome_produto,
                preco_produto: i.preco_produto,
                quantidade: i.quantidade,
                id_produto: i.id_produto,
              })),
            },
            ...(mapeado.endereco
              ? { orderAddress: { create: mapeado.endereco } }
              : {}),
            order_user: {
              create: {
                nome: mapeado.cliente.nome,
                telefone: mapeado.cliente.telefone,
                email: mapeado.cliente.email,
              },
            },
            statuses: {
              create: { status: mapeado.order.status, created_at: new Date() },
            },
          },
          select: { id: true },
        });

        if (consumo.size > 0) {
          await aplicarMovimentos(
            tx,
            [...consumo].map(([insumoId, quantidade]) => ({
              insumoId,
              quantidade: quantidade.negated(), // venda é SAÍDA
              tipo: "SAIDA_VENDA" as const,
            })),
            { tenantId: entrada.tenantId, orderId: criado.id }
          );
        }

        return criado.id;
      },
      { timeout: 15000 }
    );

    return { criado: true, orderId };
  } catch (e: any) {
    if (e?.code !== VIOLACAO_UNICA) throw e;

    const existente = await prisma.order.findUnique({
      where: { ifoodOrderId: entrada.ifoodOrderId },
      select: { id: true },
    });
    if (!existente) throw e;

    return { criado: false, orderId: existente.id };
  }
}
