import { z } from "zod";

/**
 * A area de entrega e quanto ela custa.
 *
 * ESTE ARQUIVO ESTAVA QUEBRADO DE TRES MANEIRAS, e ninguem percebeu porque
 * nenhuma tela chamava a rota:
 *
 *   1. O campo se chamava `fixedfee`, com f minusculo. O campo real e
 *      `fixedFee`. Como `z.object` descarta chave desconhecida, a taxa saia
 *      do objeto validado e o update nunca a gravava — era impossivel mudar
 *      o preco do frete, sem erro nenhum.
 *   2. `.min(1)` em tudo proibia zero. Frete gratis (`fixedFee: 0`) e taxa
 *      por km zerada sao configuracoes legitimas e comuns.
 *   3. `z.number()` recusava texto, e o painel manda tudo como string.
 *
 * Por isso aqui e `coerce`, o minimo e zero onde zero faz sentido, e os
 * nomes conferem com os do banco.
 */

const quilometros = (nome: string, minimo: number) =>
  z.coerce
    .number({ invalid_type_error: `Informe ${nome} em números.` })
    .min(minimo, `${nome} nao pode ser menor que ${minimo}.`)
    // 300 km nao e entrega de restaurante: e dedo escorregando no teclado.
    .max(300, `${nome} passou de 300 km. Confira o valor.`);

const reais = (nome: string) =>
  z.coerce
    .number({ invalid_type_error: `Informe ${nome} em números.` })
    // Zero e valido: frete gratis existe, e e uma decisao comercial comum.
    .min(0, `${nome} nao pode ser negativa.`)
    .max(1000, `${nome} passou de R$ 1.000. Confira o valor.`);

export const updateTenantZoneSchema = z.object({
  // A area precisa ter tamanho: zero km nao entrega para ninguem, e a loja
  // ficaria igual ao defeito das coordenadas zeradas.
  maxDistanceKm: quilometros("a distancia maxima", 0.1).optional(),
  fixedFee: reais("a taxa basica").optional(),
  fixedDistanceKm: quilometros("a distancia da taxa basica", 0).optional(),
  additionalKmFee: reais("a taxa por km adicional").optional(),
  tempoMaxEntre: z.coerce
    .number({ invalid_type_error: "Informe o tempo em minutos." })
    .min(1, "O tempo de entrega precisa ser de pelo menos 1 minuto.")
    .max(600, "O tempo de entrega passou de 10 horas. Confira o valor.")
    .optional(),
});
