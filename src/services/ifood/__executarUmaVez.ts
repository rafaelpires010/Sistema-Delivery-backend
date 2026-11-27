// Script de verificacao ponta a ponta. NAO e o worker de producao: nao tem
// intervalo, retry, tratamento de 429 nem emissao no socket.
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { mapearPedido } from "./mapearPedido";
import { ingerirPedido } from "./ingerirPedido";

const BASE = process.env.IFOOD_BASE_URL!;
const prisma = new PrismaClient();

async function token(): Promise<string> {
  const r = await fetch(`${BASE}/authentication/v1.0/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grantType: "client_credentials",
      clientId: process.env.IFOOD_CLIENT_ID!,
      clientSecret: process.env.IFOOD_CLIENT_SECRET!,
    }),
  });
  return (await r.json()).accessToken;
}

async function main() {
  const tok = await token();
  const h = { Authorization: `Bearer ${tok}` };

  const rEv = await fetch(`${BASE}/events/v1.0/events:polling`, { headers: h });
  if (rEv.status === 204) return console.log("nenhum evento pendente");
  const eventos: any[] = await rEv.json();
  console.log(`eventos: ${eventos.length}`);

  for (const ev of eventos) {
    console.log(`  ${ev.fullCode} pedido=${ev.orderId} merchant=${ev.merchantId}`);
    if (ev.fullCode !== "PLACED") { console.log("    (ignorado nesta verificacao)"); continue; }

    const tenant = await prisma.tenant.findUnique({
      where: { ifoodMerchantId: ev.merchantId },
      select: { id: true, slug: true },
    });
    if (!tenant) { console.log("    sem tenant para esse merchant"); continue; }

    const forma = await prisma.formasPagamento.findFirst({
      where: { tenantId: tenant.id }, select: { id: true },
    });
    if (!forma) { console.log("    tenant sem forma de pagamento"); continue; }

    const rPed = await fetch(`${BASE}/order/v1.0/orders/${ev.orderId}`, { headers: h });
    const pedido = await rPed.json();

    const mapeado = mapearPedido(pedido, () => null);
    const r = await ingerirPedido(prisma, {
      tenantId: tenant.id,
      formaPagamentoId: forma.id,
      ifoodOrderId: ev.orderId,
      mapeado,
    });
    console.log(`    -> ${r.criado ? "CRIADO" : "ja existia"} Order #${r.orderId} no tenant ${tenant.slug}`);
  }
}

main().catch((e) => console.error("FALHOU:", e.message)).finally(() => prisma.$disconnect());
