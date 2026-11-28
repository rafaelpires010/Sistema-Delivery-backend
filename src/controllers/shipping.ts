import { Request, Response } from "express";
import { calculateShippingCost } from "../services/shippingService";

export async function calculateShippingHandler(req: Request, res: Response) {
  try {
    const { tenantId, userLatitude, userLongitude } = req.body;

    if (!tenantId || !userLatitude || !userLongitude) {
      return res.status(400).json({ error: "Parâmetros incompletos." });
    }

    const shippingInfo = await calculateShippingCost(
      tenantId,
      userLatitude,
      userLongitude
    );

    if ("error" in shippingInfo) {
      /**
       * 503, nao 404, quando a LOJA esta sem coordenadas.
       *
       * 404 aqui significa "nao atendemos esse endereco", e e uma resposta
       * sobre o CLIENTE. Loja sem endereco de origem e defeito de
       * configuracao: a culpa nao e de quem esta tentando comprar, e a tela
       * precisa poder dizer coisas diferentes nos dois casos.
       */
      const status = "semCoordenadas" in shippingInfo ? 503 : 404;
      return res.status(status).json({ error: shippingInfo.error });
    }

    return res.status(200).json({
      shippingCost: shippingInfo.cost,
      deliveryTime: shippingInfo.deliveryTime,
    });
  } catch (error: unknown) {
    // Verifica se o erro é uma instância de Error
    if (error instanceof Error) {
      console.error("Erro ao calcular o frete:", error.message); // Agora podemos acessar .message
      return res.status(500).json({ error: error.message });
    } else {
      // Se não for uma instância de Error, retornamos um erro genérico
      console.error("Erro desconhecido", error);
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }
}
