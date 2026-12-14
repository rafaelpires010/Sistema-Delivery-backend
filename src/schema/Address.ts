import { z } from "zod";

export const addressSchema = z.object({
  id_user: z.number().int(), // Deve ser um número inteiro (id do usuário)
  rua: z.string().min(1, "Rua é obrigatória"), // Valida que a rua seja uma string e não vazia
  numero: z.string().min(1, "Número é obrigatório"), // Valida que o número seja uma string e não vazio
  cep: z.string().min(1),
  cidade: z.string().min(1, "Cidade é obrigatória"),
  bairro: z.string().min(1, "Bairro é obrigatório"),
  // OPCIONAL DE PROPOSITO. Este codigo e ESCRITO E NUNCA LIDO: nao entra em
  // frete, filtro, relatorio nem regra nenhuma, nos dois repositorios. Na
  // loja ele so e preenchido pela busca do CEP (`parseInt(cepInfo.ibge)`), e
  // quando essa busca nao roda — ou o ViaCEP devolve `ibge` vazio, e
  // `parseInt("")` e NaN, que no JSON vira null — o campo chega ausente.
  // Enquanto era obrigatorio, isso recusava o endereco inteiro com 400 e o
  // cliente ficava sem endereco nenhum. Recusar o que e legitimo por causa de
  // um codigo que ninguem consulta e dano puro.
  id_cidade: z.number().int().nullish(),
  estado: z.string().min(2, "Estado deve ter no mínimo 2 caracteres"),
  complemento: z.string().optional(),
});
