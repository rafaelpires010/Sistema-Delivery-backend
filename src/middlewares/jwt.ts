import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { findUserByEmail } from "../services/user";
import { ExtendedRequest } from "../types/extended-request";

/**
 * UM TOKEN SO, E ELE CARREGA O `id`.
 *
 * Aqui existia tambem um `createJWT(email)`, que assinava `{ email }` e nada
 * mais. O unico emissor era o cadastro publico de cliente da vitrine
 * (`controllers/auth.ts`) — todo o resto do sistema ja usava este
 * `gerarToken`. O `verifyJWT` abaixo nao olha o `id` do payload (ele resolve
 * o usuario pelo e-mail), entao o token curto passava normalmente; o estrago
 * aparecia nos controllers que reparseavam o header e filtravam por
 * `decoded.id`, que vinha `undefined` — e o Prisma 5 sem
 * `strictUndefinedChecks` descarta o filtro inteiro em vez de recusar.
 *
 * Os controllers foram corrigidos para usar o `req.user` que este middleware
 * carrega do banco, e o cadastro passou a usar esta funcao. Nao volte a criar
 * um emissor que assine token sem `id`.
 */
export const gerarToken = (email: string, id: number) => {
  return jwt.sign({ email, id }, process.env.DEFAULT_TOKEN as string);
};

export const verifyJWT = (
  req: ExtendedRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers["authorization"];
  if (!authHeader) return res.status(401).json({ error: "Acesso negado" });

  const token = authHeader.split(" ")[1];

  jwt.verify(
    token,
    process.env.DEFAULT_TOKEN as string,
    async (error, decoded: any) => {
      if (error) return res.status(401).json({ error: "Acesso negado" });
      const user = await findUserByEmail(decoded.email);
      if (!user) return res.status(401).json({ error: "Acesso negado" });

      req.user = user;
      next();
    }
  );
};
