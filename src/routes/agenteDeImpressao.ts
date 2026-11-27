import { Router } from "express";
import {
  autenticarAgente,
  buscarFila,
  confirmarImpressao,
  relatarFalha,
} from "../controllers/agenteDeImpressaoController";

/**
 * As rotas do agente de impressao da loja.
 *
 * Ficam FORA de /admin de proposito: ali tudo passa por `verifyJWT`, que e a
 * credencial de uma pessoa. O agente nao e uma pessoa — roda sozinho num
 * computador do balcao — e usa um token proprio da loja, trocavel no painel
 * sem mexer no login de ninguem.
 */

const router = Router();

router.use("/agente/impressao", autenticarAgente);

router.get("/agente/impressao/fila", buscarFila);
router.post("/agente/impressao/fila/:id/concluido", confirmarImpressao);
router.post("/agente/impressao/fila/:id/falhou", relatarFalha);

export default router;
