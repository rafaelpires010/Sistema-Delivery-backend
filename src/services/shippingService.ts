import { PrismaClient } from "@prisma/client";
import { calculateDistance } from "../utils/distanceCalc";

const prisma = new PrismaClient();

export async function calculateShippingCost(
  tenantId: number,
  userLatitude: number,
  userLongitude: number
) {
  try {
    // Busca as informações do Tenant
    const tenantInfo = await prisma.tenantInfo.findUnique({
      where: { tenantId },
    });

    if (!tenantInfo) {
      return { error: "Informações do Tenant não encontradas." };
    }

    /**
     * LOJA SEM COORDENADAS NAO E CLIENTE LONGE DEMAIS.
     *
     * `createTenantInfo` grava latitude e longitude como 0 e nada nunca as
     * preenche. Zero/zero fica no Atlantico, a uns 7.000 km de qualquer
     * endereco do Brasil: NENHUMA zona cobre isso, e toda tentativa de pedido
     * caia no "nao atende a sua regiao" — a mesma mensagem de quem mora longe
     * de verdade.
     *
     * O efeito foi uma loja que parecia funcionando e nao vendia para
     * ninguem, sem um erro em lugar nenhum. Separar os dois casos e o que
     * transforma isso de misterio em recado.
     */
    const semCoordenadas =
      !Number.isFinite(tenantInfo.latitude) ||
      !Number.isFinite(tenantInfo.longitude) ||
      (tenantInfo.latitude === 0 && tenantInfo.longitude === 0);

    if (semCoordenadas) {
      console.error(
        `[frete] tenant ${tenantId} esta sem coordenadas (lat=${tenantInfo.latitude}, ` +
          `lon=${tenantInfo.longitude}). Nenhum endereco sera atendido ate isso ser corrigido.`
      );
      return {
        error:
          "A loja ainda nao configurou o endereco de origem das entregas. " +
          "Avise o estabelecimento: sem isso nenhum pedido pode ser calculado.",
        semCoordenadas: true,
      };
    }

    console.log("Tenant Info:", tenantInfo);

    // Calcula a distância entre o Tenant e o cliente
    const distanceKm = calculateDistance(
      tenantInfo.latitude,
      tenantInfo.longitude,
      userLatitude,
      userLongitude
    );

    console.log("Distância Calculada:", distanceKm);

    // Busca as zonas de entrega do Tenant e aplica o cálculo com base na distância
    const zones = await prisma.zone.findMany({
      where: { tenantId },
      orderBy: { maxDistanceKm: "asc" },
    });

    console.log("Zonas Encontradas:", zones);

    for (const zone of zones) {
      if (distanceKm <= zone.maxDistanceKm) {
        let totalFee = zone.fixedFee;
        // Verifica se a distância está dentro da cobertura da taxa fixa
        if (distanceKm > zone.fixedDistanceKm) {
          // Calcula a taxa fixa + taxa adicional por zona
          const extraDistance = distanceKm - zone.fixedDistanceKm;
          const additionalFee = Math.ceil(extraDistance) * zone.additionalKmFee;
          totalFee += additionalFee;
        }
        return {
          cost: totalFee,
          deliveryTime: zone.tempoMaxEntre,
        };
      }
    }

    // Aqui sim e o caso legitimo: a loja esta no lugar certo e o cliente
    // esta fora do alcance dela.
    return { error: "Estabelecimento não atende a sua região :(" };
  } catch (error) {
    console.error("Erro ao calcular o frete:", error);
    throw error; // Rethrow para ser capturado no controller
  }
}
