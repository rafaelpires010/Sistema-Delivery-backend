import express from "express";
import {
  getProductsByTenantActive,
  getProductById,
  createProduct,
  deleteProduct,
} from "../controllers/productController";
import upload from "../middlewares/upload";
import { verifyJWT } from "../middlewares/jwt";
import { exigirMembroDoTenant } from "../middlewares/tenantMembership";

const router = express.Router();

// As duas leituras sao o CARDAPIO PUBLICO e ficam abertas: e o que a vitrine
// mostra a quem ainda nao tem conta. Chamadas em
// delivery-hub-multitenant/src/lib/useApi.ts:37 e :62, as duas com GET.
router.get("/:tenantSlug/products", getProductsByTenantActive);

router.get("/:tenantSlug/products/:productId", getProductById);

/**
 * As duas ESCRITAS nao tinham autenticacao nenhuma.
 *
 * Montadas na raiz do servidor, deixavam qualquer um na internet cadastrar
 * produto em qualquer loja — com upload para o S3 junto — e apagar qualquer
 * produto de qualquer loja.
 *
 * O painel nao usa estas: ele cadastra e apaga por /admin/:tenantSlug/
 * products (useApi.ts:662,700). Nenhum dos quatro frontends manda POST ou
 * DELETE para ca; so os dois GET acima sao chamados, e pela vitrine.
 *
 * Mesmo assim ficam FECHADAS em vez de removidas: um 403 para um chamador
 * que eu nao enxergo daqui se conserta mudando o token, uma rota que sumiu
 * vira tela quebrada sem pista nenhuma.
 */
router.post(
  "/:tenantSlug/products",
  verifyJWT,
  exigirMembroDoTenant,
  upload.single("img"),
  createProduct
);

router.delete(
  "/:tenantSlug/products/:productId",
  verifyJWT,
  exigirMembroDoTenant,
  deleteProduct
);

//router.put(
//"/:tenantSlug/products/:productId",
//upload.single("img"),
//updateProduct
//);

export default router;
