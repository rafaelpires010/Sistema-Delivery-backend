import { NextFunction, Response } from "express";
import { prisma } from "../lib/prisma";
import { ExtendedRequest } from "../types/extended-request";

/**
 * Amarra o chamador ao :tenantSlug da rota.
 *
 * O verifyJWT valida o token e carrega o usuario, mas nunca conferiu que
 * ele pertence ao tenant da URL — cada controller escopa suas queries pelo
 * slug, isto e, pelo slug que o chamador escolher. Nas rotas de escrita de
 * estoque isso deixava qualquer JWT valido gravar linhas PERMANENTES no
 * razao de outro tenant, porque o razao e append-only e a remocao e
 * bloqueada por trigger.
 *
 * Roda SEMPRE depois do verifyJWT, que e quem popula req.user. Sem ele o
 * middleware devolve 401 em vez de estourar.
 *
 * A consulta e a mesma que vendasController.ts:284-295 ja fazia certo;
 * aqui ela virou compartilhada.
 */
export const exigirMembroDoTenant = async (
  req: ExtendedRequest,
  res: Response,
  next: NextFunction
) => {
  const { tenantSlug } = req.params;

  if (!req.user) {
    return res.status(401).json({ error: "Acesso negado" });
  }

  const userTenant = await prisma.userTenant.findFirst({
    where: { userId: req.user.id, tenant: { slug: tenantSlug } },
    select: { id: true, tenantId: true },
  });

  if (!userTenant) {
    return res.status(403).json({ error: "Usuário sem acesso ao tenant" });
  }

  req.userTenantId = userTenant.id;
  req.tenantId = userTenant.tenantId;
  next();
};
