import express from "express";
import {
  getAllOrders,
  createOrder,
  getOrderById,
  getAllOrdersByUserAndTenant,
  getGuestOrderByToken,
  updateOrderStatus,
} from "../controllers/orderController";
import { verifyJWT } from "../middlewares/jwt";
import { exigirMembroDoTenant } from "../middlewares/tenantMembership";

const router = express.Router();

// Rota para obter todos os pedidos de um tenant específico
router.get("/:tenantSlug/orders", verifyJWT, getAllOrders);

router.get("/:tenantSlug/user/orders", verifyJWT, getAllOrdersByUserAndTenant);

router.get("/:tenantSlug/guest-order", getGuestOrderByToken);

// Rota para obter um pedido do tenant.
router.get("/:tenantSlug/order/:id", verifyJWT, getOrderById);

// Rota para criar um novo pedido para um tenant específico
//
// ABERTA DE PROPOSITO: e o checkout da vitrine, e o cliente pode fechar
// pedido sem conta (`guestInfo`). E a unica escrita desta tabela que nao
// exige token. Chamada em delivery-hub-multitenant/src/lib/useApi.ts:369.
router.post("/:tenantSlug/orders", createOrder);

/**
 * Rota para atualizar o status de um pedido.
 *
 * NAO TINHA MIDDLEWARE NENHUM. O `updateOrderStatus` confere que o pedido e
 * da loja do slug, nunca QUEM esta pedindo a mudanca: qualquer um na
 * internet avancava ou cancelava o pedido de qualquer loja. E cancelar nao e
 * reversivel — `estornarPedido` roda dentro da transacao e grava linhas no
 * razao de estoque, que e append-only e tem a remocao barrada por trigger.
 *
 * A esteira do painel usa PUT /admin/:tenantSlug/order/status/:orderId, que
 * ja esta fechada; nenhum dos quatro frontends chama esta aqui.
 */
router.put(
  "/:tenantSlug/orders/:orderId/status",
  verifyJWT,
  exigirMembroDoTenant,
  updateOrderStatus
);

export default router;
