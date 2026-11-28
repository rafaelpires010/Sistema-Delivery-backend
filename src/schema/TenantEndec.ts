import { z } from "zod";

/**
 * Coordenada do PONTO DE PARTIDA das entregas.
 *
 * O frete e a distancia em linha reta daqui ate o cliente. Fora de faixa —
 * ou em zero/zero, que e o default gravado por `createTenantInfo` — a loja
 * cai no meio do Atlantico e nenhum endereco do Brasil entra em zona nenhuma.
 *
 * `coerce` porque o formulario manda texto: sem ele "-19.81" vira erro de
 * tipo e o lojista le "dados invalidos" sem saber de qual campo.
 */
const coordenada = (min: number, max: number, nome: string) =>
  z.coerce
    .number({ invalid_type_error: `Informe a ${nome} como número.` })
    .min(min, `A ${nome} vai de ${min} a ${max}.`)
    .max(max, `A ${nome} vai de ${min} a ${max}.`);

export const updateTenantEndecSchema = z.object({
  rua: z.string().optional(),
  cep: z.string().optional(),
  numero: z.string().optional(),
  cidade: z.string().optional(),
  estado: z.string().optional(),
  bairro: z.string().optional(),
  latitude: coordenada(-90, 90, "latitude").optional(),
  longitude: coordenada(-180, 180, "longitude").optional(),
});
