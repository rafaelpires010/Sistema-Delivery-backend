import { Request } from "express";
import { User } from "./User";

export type ExtendedRequest = Request & {
  user?: User;
  tenantId?: number;
  /** id do vinculo UserTenant do chamador, resolvido por
   *  exigirMembroDoTenant. E o autor gravado no razao append-only. */
  userTenantId?: number;
};
