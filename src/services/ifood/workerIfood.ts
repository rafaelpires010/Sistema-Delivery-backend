import type { PrismaClient } from "@prisma/client";
import { chamarIfood, ifoodConfigurado } from "./api";
import { mapearPedido } from "./mapearPedido";
import { ingerirPedido } from "./ingerirPedido";
import { aplicarEventoStatus } from "./aplicarEventoStatus";

/**
 * Worker de polling do iFood.
 *
 * Ordem que não pode inverter: grava no banco PRIMEIRO, confirma o evento
 * DEPOIS. O acknowledgment apaga o evento da fila do iFood — confirmar antes de
 * persistir e morrer no meio significa perder o pedido para sempre, sem nenhum
 * rastro de que ele existiu.
 *
 * Evento que não deu para tratar (loja desconhecida, pedido não ingerido, tipo
 * que não mapeamos) também é confirmado: ele nunca vai passar a dar certo, e
 * deixá-lo na fila só faria o polling crescer sem limite.
 */

const INTERVALO_MS = 30_000;

export type OpcoesWorker = {
  intervaloMs?: number;
  aoFalhar?: (erro: unknown) => void;
};

type Evento = {
  id: string;
  fullCode: string;
  orderId: string;
  merchantId: string;
};

export function iniciarWorkerIfood(
  prisma: PrismaClient,
  io: { to: (sala: string) => { emit: (evento: string, dados: unknown) => void } } | null,
  opcoes: OpcoesWorker = {}
) {
  if (!ifoodConfigurado()) {
    console.log("[ifood] credenciais ausentes no .env, worker nao iniciado");
    return () => {};
  }
  async function processar(ev: Evento): Promise<void> {
    if (ev.fullCode === "PLACED") {
      const tenant = await prisma.tenant.findUnique({
        where: { ifoodMerchantId: ev.merchantId },
        select: { id: true },
      });
      if (!tenant) return;

      const forma = await prisma.formasPagamento.findFirst({
        where: { tenantId: tenant.id },
        select: { id: true },
      });
      if (!forma) {
        console.log(`[ifood] tenant ${tenant.id} sem forma de pagamento`);
        return;
      }

      const r = await chamarIfood(`/order/v1.0/orders/${ev.orderId}`);
      if (!r.ok) throw new Error(`pedido ${ev.orderId}: HTTP ${r.status}`);

      const { criado, orderId } = await ingerirPedido(prisma, {
        tenantId: tenant.id,
        formaPagamentoId: forma.id,
        ifoodOrderId: ev.orderId,
        mapeado: mapearPedido(await r.json(), () => null),
      });

      if (criado) {
        console.log(`[ifood] pedido ${ev.orderId} -> Order #${orderId}`);
        await avisarPainel(tenant.id, orderId);
      }
      return;
    }

    const r = await aplicarEventoStatus(prisma, {
      ifoodOrderId: ev.orderId,
      evento: ev.fullCode,
    });
    if (r.aplicado) {
      console.log(`[ifood] Order #${r.orderId} -> ${r.status}`);
      const pedido = await prisma.order.findUnique({
        where: { id: r.orderId! },
        select: { id_tenant: true },
      });
      if (pedido) await avisarPainel(pedido.id_tenant, r.orderId!);
    }
  }

  /** Mesmo evento e mesma sala que o canal próprio usa, para o painel não precisar saber a origem. */
  async function avisarPainel(tenantId: number, orderId: number) {
    if (!io) return;
    const pedido = await prisma.order.findUnique({
      where: { id: orderId },
      include: { products: true, orderAddress: true, order_user: true },
    });
    if (!pedido) return;
    const { order_user, ...resto } = pedido;
    io.to(`tenant-${tenantId}`).emit("new_order", { ...resto, user: order_user });
  }

  async function tick() {
    const r = await chamarIfood("/events/v1.0/events:polling");
    if (r.status === 204) return;
    if (!r.ok) throw new Error(`polling: HTTP ${r.status}`);

    const eventos: Evento[] = await r.json();
    const confirmar: { id: string }[] = [];

    for (const ev of eventos) {
      try {
        await processar(ev);
        confirmar.push({ id: ev.id });
      } catch (e) {
        // Evento que falhou NAO entra no acknowledgment: fica na fila e volta
        // no proximo polling, quando o problema pode ja ter passado.
        console.error(`[ifood] falha no evento ${ev.id}:`, (e as Error).message);
      }
    }

    if (confirmar.length) {
      await chamarIfood("/order/v1.0/events/acknowledgment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(confirmar),
      });
    }
  }

  const intervalo = setInterval(() => {
    tick().catch((e) => {
      console.error("[ifood] polling falhou:", (e as Error).message);
      opcoes.aoFalhar?.(e);
    });
  }, opcoes.intervaloMs ?? INTERVALO_MS);

  console.log(`[ifood] worker iniciado (a cada ${(opcoes.intervaloMs ?? INTERVALO_MS) / 1000}s)`);
  return () => clearInterval(intervalo);
}
