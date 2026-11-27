import { chamarIfood } from "./api";
import type { TransporteCatalogo } from "./sincronizarCatalogo";

/**
 * Adaptador HTTP do transporte de catálogo — a fronteira de IO.
 *
 * Não tem teste unitário: testar um adaptador contra um fetch falso testaria o
 * falso. O que ele faz é verificado contra a API real da loja de teste, e toda
 * a lógica que decide O QUE enviar vive em sincronizarCatalogo, que é testada.
 */

async function exigirOk(r: Response, o_que: string) {
  if (r.ok) return r;
  const corpo = await r.text();
  throw new Error(`${o_que}: HTTP ${r.status} ${corpo.slice(0, 300)}`);
}

/** O catálogo DEFAULT da loja. É onde as categorias moram. */
export async function descobrirCatalogoDefault(merchantId: string): Promise<string> {
  const r = await exigirOk(
    await chamarIfood(`/catalog/v2.0/merchants/${merchantId}/catalogs`),
    "listar catalogos"
  );
  const catalogos: { catalogId: string; context: string[] }[] = await r.json();
  const padrao =
    catalogos.find((c) => c.context?.includes("DEFAULT")) ?? catalogos[0];
  if (!padrao) throw new Error(`merchant ${merchantId} nao tem catalogo`);
  return padrao.catalogId;
}

export function criarTransporteCatalogo(
  merchantId: string,
  catalogId: string
): TransporteCatalogo {
  const base = `/catalog/v2.0/merchants/${merchantId}`;
  const json = (corpo: unknown): RequestInit => ({
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });

  return {
    criarCategoria: async (categoria) => {
      const r = await exigirOk(
        await chamarIfood(`${base}/catalogs/${catalogId}/categories`, {
          method: "POST",
          ...json({ ...categoria, template: "DEFAULT" }),
        }),
        `criar categoria ${categoria.externalCode}`
      );
      const criada = await r.json();
      return { id: criada.id };
    },

    enviarItem: async (payload) => {
      await exigirOk(
        await chamarIfood(`${base}/items`, { method: "PUT", ...json(payload) }),
        `enviar item ${payload.item.externalCode}`
      );
    },

    atualizarPrecoItem: async (itemId, valor) => {
      await exigirOk(
        await chamarIfood(`${base}/items/price`, {
          method: "PATCH",
          ...json({ itemId, price: { value: valor } }),
        }),
        `preco do item ${itemId}`
      );
    },

    atualizarStatusItem: async (itemId, status) => {
      await exigirOk(
        await chamarIfood(`${base}/items/status`, {
          method: "PATCH",
          ...json({ itemId, status }),
        }),
        `status do item ${itemId}`
      );
    },
  };
}
