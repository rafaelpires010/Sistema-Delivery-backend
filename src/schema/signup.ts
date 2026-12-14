import { z } from "zod";

const phoneRegex = /^\+?[0-9]{10,11}$/;

export const signupSchema = z.object({
  nome: z
    .string({ message: "Nome é obrigatório" })
    .min(3, { message: "O nome deve ter pelo menos 3 caracteres." })
    .max(50, { message: "O nome deve ter no máximo 50 caracteres." }),
  telefone: z.string({ message: "Telefone é obrigatório" }).regex(phoneRegex, {
    message: "Número de celular inválido. Deve conter 10 ou 11 dígitos.",
  }),
  email: z
    .string({ message: "Email é obrigatório" })
    .email({ message: "O email deve ser válido." })
    .transform((email) => email.trim()), // Remove espaços ao redor, se houver
  senha: z
    .string({ message: "Senha é obrigatória" })
    .min(6, { message: "A senha deve ter pelo menos 6 caracteres." })
    .max(30, { message: "A senha deve ter no máximo 30 caracteres." }),
});

// NAO VOLTE A ACEITAR `admin` AQUI.
//
// Este schema valida o corpo de POST /signup, que e publico e sem token: e o
// cadastro de cliente da vitrine. Enquanto ele aceitou `admin: z.boolean()`,
// qualquer pessoa na internet mandava {"admin": true} no cadastro e o
// controller criava um UserRole com o SUPER_ADMIN_ROLE — o mesmo vinculo que
// o signinSuperAdmin confere. Um campo opcional no schema do cadastro valia
// acesso de super admin da plataforma.
//
// O `z.object` do zod DESCARTA chave desconhecida em vez de recusar o corpo,
// entao um cliente antigo que ainda mande `admin` continua recebendo 201.
// Super admin se cria pelo seed (src/seed.ts), com acesso ao banco.
