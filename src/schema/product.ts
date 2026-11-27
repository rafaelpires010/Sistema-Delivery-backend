import { z } from "zod";

export const createProductSchema = z.object({
  nome: z.string().min(1, "Nome é obrigatório"),
  img: z.string().url("Imagem deve ser uma URL válida").nullable().optional(),
  id_category: z
    .number()
    .int()
    .positive("ID da categoria deve ser um número positivo"),
  /**
   * Zero E um preco valido: brinde, cortesia, item que so existe para ser
   * escolhido como complemento. O que nao pode e chegar aqui por OMISSAO —
   * campo vazio e "esqueci", nao "e de graca". Quem garante a diferenca e a
   * camada acima, que recusa o campo ausente antes de converter para numero.
   */
  preco: z.number().nonnegative("Preço não pode ser negativo"),
  descricao: z.string().optional(),
  id_tenant: z.number().int().positive("ID do tenant é obrigatório"),
  isComplement: z.boolean().optional(),
});

export const updateProductSchema = z.object({
  nome: z.string().min(1, "Nome é obrigatório").optional(),
  img: z.string().url("Imagem deve ser uma URL válida").nullable().optional(),
  id_category: z
    .number()
    .int()
    .positive("ID da categoria deve ser um número positivo")
    .optional(),
  preco: z.number().nonnegative("Preço não pode ser negativo").optional(),
  descricao: z.string().optional(),
  isComplement: z.boolean().optional(),
});
