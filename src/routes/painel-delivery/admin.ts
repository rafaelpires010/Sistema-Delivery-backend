import { Router } from "express";
import * as authTenant from "../../controllers/authTenant";
import {
  getAllTenantByUser,
  getTenantBySlug,
  getTenantOpenClose,
  setTenantOpenClose,
  updateTenantEnder,
  updateTenantFunc,
  updateTenantInfos,
  updateTenantLayout,
  updateTenantZone,
} from "../../controllers/tenantController";
import {
  createProduct,
  deleteProduct,
  getProductById,
  getProductsByTenant,
  updateProduct,
  toggleProductStatus,
} from "../../controllers/productController";
import { verifyJWT } from "../../middlewares/jwt";
import {
  createCategory,
  deleteCategory,
  getCategoriesByTenant,
  getCategoryById,
  updateCategory,
  toggleCategoryStatus,
  reordenarCategorias,
} from "../../controllers/categoriesController";
import upload from "../../middlewares/upload";
import {
  createOrder,
  getAllOrders,
  getOrderById,
  updateOrderStatus,
} from "../../controllers/orderController";
import { authorizeRole } from "../../middlewares/hasRole";
import { authorizeClaim } from "../../middlewares/hasClaim";
import {
  addBanner,
  deleteBannerByID,
  getBannersByTenant,
} from "../../controllers/bannerController";
import {
  getCuponsByTenant,
  createCupom,
  updateCupom,
  deleteCupom,
  cupomToggleStatus,
} from "../../controllers/CuponsController";
import {
  createCampanha,
  deleteCampanha,
  getCampanhaById,
  getCampanhasByTenant,
  updateCampanha,
} from "../../controllers/campanhasController";
import {
  findUsersWithOrders,
  findUsersByLoggedUserTenants,
  createUser,
  toggleUserStatus,
  findUserById,
  findUserTenants,
} from "../../controllers/userController";
import {
  getAllClaims,
  getAllRoles,
} from "../../controllers/rolesClaimsController";
import { createVenda, cancelarVenda } from "../../controllers/vendasController";
import {
  getAllFormasPagamentoDelivery,
  getAllFormasPagamento,
  criarNovaFormaPagamento,
  editarFormaPagamento,
  deletarFormaPagamento,
  toggleFormaPagamentoStatus,
} from "../../controllers/formaPagamentoController";
import {
  alteraStatusVenda,
  confirmaVenda,
} from "../../controllers/vendasController";
import {
  getRelatorioByData,
  getResumoRelatorio,
  getDashboardData,
} from "../../controllers/relatorioProdutosController";

import {
  createComplementsGroup,
  getAllComplementsGroups,
  getComplementsGroupById,
  updateComplementsGroup,
  deleteComplementsGroup,
  toggleComplementsGroupStatus,
  definirProdutosDoGrupo,
  reordenarGrupos,
} from "../../controllers/complementsController";
import {
  linkComplementToGroup,
  unlinkComplementFromGroup,
  getLinkedProducts,
  definirPrecoDaOpcao,
} from "../../controllers/complementController";
import {
  listarInsumos,
  criarInsumo,
  atualizarInsumo,
  excluirInsumo,
} from "../../controllers/insumoController";
import {
  listarFichas,
  obterFicha,
  obterFichaDeInsumo,
  obterUsoDoInsumo,
  salvarFicha,
  salvarFichaDeInsumo,
} from "../../controllers/fichaTecnicaController";
import {
  registrarEntrada,
  registrarPerda,
  registrarAjuste,
  registrarProducao,
  listarMovimentos,
} from "../../controllers/movimentoController";
import { planejarCompra } from "../../controllers/compraController";
import {
  listarVendas,
  registrarVenda,
} from "../../controllers/balcaoController";
import {
  imprimirPedido,
  notaDoPedido,
  gerarTokenDoAgenteDaLoja,
  filaDaImpressora,
  obterImpressora,
  salvarImpressora,
  testarImpressora,
} from "../../controllers/impressoraController";
import {
  listarCompras,
  obterCompra,
  registrarCompra,
} from "../../controllers/compraDeInsumosController";
import {
  custoDaFichaDoProduto,
  custoDosProdutos,
} from "../../controllers/custoDeProdutoController";
import {
  atualizarDespesaFixa,
  atualizarLancamento,
  criarCategoria,
  criarDespesaFixa,
  criarLancamento,
  estornarConta,
  excluirDespesaFixa,
  excluirLancamento,
  excluirRegra,
  listarCategorias,
  atualizarCategoria,
  listarContas,
  listarDespesasFixas,
  listarRegras,
  obterFluxo,
  obterPrecificacao,
  obterResultado,
  pagarConta,
  salvarParametrosDePreco,
  salvarRegra,
  obterSaldoDoCaixa,
  ajustarCaixa,
} from "../../controllers/financeiroController";
import {
  getReconciliacao,
  getAlertas,
  definirEstoqueFechaCardapio,
} from "../../controllers/estoqueSaudeController";
import { exigirMembroDoTenant } from "../../middlewares/tenantMembership";
import {
  sincronizarCardapioIfood,
  obterIntegracaoIfood,
  listarMerchantsDisponiveis,
  vincularMerchantIfood,
  desvincularMerchantIfood,
  listarMotivosDeCancelamento,
} from "../../controllers/ifoodController";
import {
  listarFornecedores,
  criarFornecedor,
  atualizarFornecedor,
  excluirFornecedor,
} from "../../controllers/fornecedorController";

const router = Router();

/**
 * O PAR QUE FECHA UMA ROTA DE LOJA.
 *
 * O `verifyJWT` prova QUEM esta chamando; o `exigirMembroDoTenant` prova que
 * esse alguem pertence a loja do `:tenantSlug`. Sozinho, o `verifyJWT` so
 * garante que o token vale: qualquer lojista logado podia mandar o slug da
 * loja do vizinho e era atendido, porque os controllers resolvem a loja pelo
 * slug que o CHAMADOR escolhe.
 *
 * Vale para toda rota com `:tenantSlug`. As que nao tem — /signin, /ping e as
 * de usuario — nao podem usa-lo: nao ha loja na URL para amarrar.
 */
const daLoja = [verifyJWT, exigirMembroDoTenant] as const;

//LOGIN

// Aberta de proposito: e aqui que o token nasce.
router.post("/signin", authTenant.signin);

//Rotas Tenant

router.get("/ping", (req, res) => res.json({ pong: true, admin: true }));

router.get("/:tenantSlug", ...daLoja, getTenantBySlug);

// SEM :tenantSlug na rota: a lista sai do usuario do token, e e o proprio
// controller que a escopa por `userId`. Nao ha loja na URL para amarrar.
router.get("/user/tenants", verifyJWT, getAllTenantByUser);

router.get("/:tenantSlug/products", ...daLoja, getProductsByTenant);

router.get("/:tenantSlug/products/:productId", ...daLoja, getProductById);

router.get("/:tenantSlug/toggleOpenClose", ...daLoja, getTenantOpenClose);

router.post("/:tenantSlug/toggleOpenClose", ...daLoja, setTenantOpenClose);

/**
 * As cinco telas de configuracao da loja.
 *
 * O `verifyJWT` estava registrado DEPOIS do controller. O Express chama os
 * handlers na ordem em que foram dados: o controller respondia, e a resposta
 * ja enviada fazia o `verifyJWT` nunca barrar nada. As cinco rotas ficaram
 * abertas para qualquer um na internet — logo, horario, zona de entrega,
 * preco do frete e endereco da loja eram reescritos sem token nenhum.
 *
 * O `upload` tambem vem depois da autenticacao: subir a imagem antes de
 * saber quem e o chamador paga o S3 de um pedido que vai ser recusado.
 */
router.put(
  "/:tenantSlug/layout/:tenantId",
  verifyJWT,
  exigirMembroDoTenant,
  upload.single("img"),
  updateTenantLayout
);

//edição das Informações
router.put(
  "/:tenantSlug/infos/:tenantId",
  verifyJWT,
  exigirMembroDoTenant,
  updateTenantInfos
);

//edição das Zonas de entrega
router.put(
  "/:tenantSlug/zones/:tenantId",
  verifyJWT,
  exigirMembroDoTenant,
  updateTenantZone
);

//edição dos horarios de funcionamento
router.put(
  "/:tenantSlug/funcionamento/:tenantId",
  verifyJWT,
  exigirMembroDoTenant,
  updateTenantFunc
);

//edição do endereço
router.put(
  "/:tenantSlug/endereco/:tenantId",
  verifyJWT,
  exigirMembroDoTenant,
  updateTenantEnder
);

//Rotas Categorias

router.get("/:tenantSlug/categories", ...daLoja, getCategoriesByTenant);

/* Antes de "/:categoryId": com a rota dinamica primeiro, "ordem" seria lido
   como um id e cairia no handler errado. */
router.put(
  "/:tenantSlug/categories/ordem",
  verifyJWT,
  exigirMembroDoTenant,
  reordenarCategorias
);

router.get("/:tenantSlug/categories/:categoryId", ...daLoja, getCategoryById);

// A autenticacao vem antes do `upload`: gravar a imagem no S3 antes de saber
// quem chama paga o armazenamento de um pedido que vai ser recusado.
router.post(
  "/:tenantSlug/categories",
  ...daLoja,
  upload.single("img"),
  createCategory
);

// Mesmo defeito das rotas de configuracao: o `verifyJWT` vinha depois do
// controller e nunca chegava a rodar.
router.put(
  "/:tenantSlug/categories/:categoryId",
  verifyJWT,
  exigirMembroDoTenant,
  upload.single("img"),
  updateCategory
);

router.delete("/:tenantSlug/categories/:categoryId", ...daLoja, deleteCategory);

router.put(
  "/:tenantSlug/categories/:categoryId/toggle-status",
  ...daLoja,
  toggleCategoryStatus
);

//Rotas Order

// Rota para obter todos os pedidos de um tenant específico
router.get("/:tenantSlug/orders", ...daLoja, getAllOrders);

// Balcao: a venda nasce concluida e NAO entra na esteira acima. Exige membro
// do tenant, nao so JWT — quem registra venda mexe no estoque e no caixa.
router.post(
  "/:tenantSlug/balcao/vendas",
  verifyJWT,
  exigirMembroDoTenant,
  registrarVenda
);
router.get(
  "/:tenantSlug/balcao/vendas",
  verifyJWT,
  exigirMembroDoTenant,
  listarVendas
);

// A impressora da cozinha. Quem imprime e o SERVIDOR: o tablet do balcao so
// enxerga as impressoras do tablet, nunca a termica da cozinha.
router.get("/:tenantSlug/impressora", verifyJWT, exigirMembroDoTenant, obterImpressora);
router.put("/:tenantSlug/impressora", verifyJWT, exigirMembroDoTenant, salvarImpressora);

// O agente da loja: um token proprio, mostrado uma vez so, e a fila que ele
// consome. Gerar de novo invalida o anterior — e assim que se tira o acesso
// de um computador que saiu da loja.
router.post(
  "/:tenantSlug/impressora/agente/token",
  verifyJWT,
  exigirMembroDoTenant,
  gerarTokenDoAgenteDaLoja
);
router.get(
  "/:tenantSlug/impressora/fila",
  verifyJWT,
  exigirMembroDoTenant,
  filaDaImpressora
);
// Testa o que foi DIGITADO, antes de salvar: conferir o endereco com a
// impressora na frente e o unico jeito honesto de saber que acertou.
router.post("/:tenantSlug/impressora/teste", verifyJWT, exigirMembroDoTenant, testarImpressora);
router.post(
  "/:tenantSlug/pedidos/:orderId/imprimir",
  verifyJWT,
  exigirMembroDoTenant,
  imprimirPedido
);
// A mesma nota em texto, para a tela mostrar e para o navegador imprimir
// quando a loja ainda nao cadastrou impressora.
router.get("/:tenantSlug/pedidos/:orderId/nota", verifyJWT, exigirMembroDoTenant, notaDoPedido);

// Rota para criar um novo pedido para um tenant específico
//
// E a rota do PAINEL. O cliente da vitrine cria pedido por POST
// /:tenantSlug/orders (routes/orderRouter.ts), que fica fora de /admin e
// continua aberta a quem nao tem conta.
router.post("/:tenantSlug/order", ...daLoja, createOrder);

// Rota para obter um pedido do tenant.
router.get("/:tenantSlug/order/:id", ...daLoja, getOrderById);

// Rota para atualizar o status de um pedido específico
router.put("/:tenantSlug/order/status/:orderId", ...daLoja, updateOrderStatus);

//Rotas Products

// As duas leituras de produto ja estao registradas la em cima; o Express
// atende sempre a primeira, entao um segundo registro identico aqui era
// codigo morto que so dava a impressao de haver duas rotas diferentes.

router.post(
  "/:tenantSlug/products",
  ...daLoja,
  upload.single("img"),
  createProduct
);

router.delete("/:tenantSlug/products/:productId", ...daLoja, deleteProduct);

// Mesmo defeito: o `verifyJWT` no fim deixava qualquer um reescrever preco,
// nome e foto de qualquer produto de qualquer loja.
router.put(
  "/:tenantSlug/products/:productId",
  verifyJWT,
  exigirMembroDoTenant,
  upload.single("img"),
  updateProduct
);

router.put(
  "/:tenantSlug/products/:productId/toggle-status",
  ...daLoja,
  toggleProductStatus
);

//Rotas Complements

// Rotas para grupos de complementos
//
// `exigirMembroDoTenant` em TODAS: o id do grupo e global e vem da URL, e o
// verifyJWT sozinho so prova que o token e valido — nao que quem o traz e
// desta loja. Sem o middleware, qualquer lojista logado reescrevia o grupo
// de qualquer outra loja mandando o proprio slug com o id alheio.
router.post(
  "/:tenantSlug/groups",
  verifyJWT,
  exigirMembroDoTenant,
  createComplementsGroup
);
router.get(
  "/:tenantSlug/groups",
  verifyJWT,
  exigirMembroDoTenant,
  getAllComplementsGroups
);
// Antes de "/groups/:groupId": com a rota dinamica primeiro, "reordenar" seria
// lido como id de grupo.
router.put(
  "/:tenantSlug/groups/reordenar",
  verifyJWT,
  exigirMembroDoTenant,
  reordenarGrupos
);
router.get(
  "/:tenantSlug/groups/:groupId",
  verifyJWT,
  exigirMembroDoTenant,
  getComplementsGroupById
);
router.put(
  "/:tenantSlug/groups/:groupId",
  verifyJWT,
  exigirMembroDoTenant,
  updateComplementsGroup
);
router.delete(
  "/:tenantSlug/groups/:groupId",
  verifyJWT,
  exigirMembroDoTenant,
  deleteComplementsGroup
);
// Mesmo formato de /products/:id/toggle-status e /categories/:id/toggle-status:
// as tres coisas que o lojista liga e desliga respondem da mesma maneira.
router.put(
  "/:tenantSlug/groups/:groupId/toggle-status",
  verifyJWT,
  exigirMembroDoTenant,
  toggleComplementsGroupStatus
);

// Em QUAIS produtos o grupo e oferecido. Inverte a pergunta do lado do
// produto: em vez de abrir doze lanches para marcar o mesmo grupo, marca-se
// os doze aqui de uma vez. Substitui a lista inteira (`set`).
router.put(
  "/:tenantSlug/groups/:groupId/produtos",
  verifyJWT,
  exigirMembroDoTenant,
  definirProdutosDoGrupo
);

// Rotas para complementos
router.post("/:tenantSlug/complements/link", ...daLoja, linkComplementToGroup);
router.delete(
  "/:tenantSlug/complements/:complementsId/products/:productId",
  ...daLoja,
  unlinkComplementFromGroup
);
// Esta nao tinha autenticacao NENHUMA — nem o verifyJWT. A vitrine nao a usa:
// o cardapio publico ja traz os complementos dentro do produto
// (getProductsByTenantActive), entao fecha-la nao tira nada do cliente.
router.get(
  "/:tenantSlug/complements/:complementsId/products",
  ...daLoja,
  getLinkedProducts
);
// O preco de uma opcao DENTRO de um grupo: R$ 8,00 avulso, R$ 0,00 no combo.
// Mora na ligacao e nao no produto, por isso a rota e do par grupo+produto.
router.put(
  "/:tenantSlug/complements/:complementsId/products/:productId/preco",
  ...daLoja,
  definirPrecoDaOpcao
);

//Rotas Banner
//
// O POST era um upload de arquivo SEM autenticacao: o `verifyJWT` no fim da
// lista nunca rodava, entao qualquer um na internet gravava imagem no bucket
// da loja e a punha no topo do cardapio. A autenticacao vem antes do
// `upload` justamente para que o arquivo nem chegue ao S3.
router.post(
  "/:tenantSlug/banners",
  verifyJWT,
  exigirMembroDoTenant,
  upload.single("img"),
  addBanner
);

// A vitrine tem a sua propria leitura publica de banners (routes/bannerRoute).
// Esta aqui e a do painel e fica fechada como as demais.
router.get(
  "/:tenantSlug/banners",
  verifyJWT,
  exigirMembroDoTenant,
  getBannersByTenant
);

router.delete("/:tenantSlug/banner/:bannerId", ...daLoja, deleteBannerByID);

//Rotas Cupom
router.get("/:tenantSlug/cupons", ...daLoja, getCuponsByTenant);
router.post("/:tenantSlug/cupons", ...daLoja, createCupom);
router.put("/:tenantSlug/cupons/:cupomId", ...daLoja, updateCupom);
router.delete("/:tenantSlug/cupons/:cupomId", ...daLoja, deleteCupom);
router.put(
  "/:tenantSlug/cupons/:cupomId/toggle-status",
  ...daLoja,
  cupomToggleStatus
);

//Rotas Campanhas
router.get("/:tenantSlug/campanhas", ...daLoja, getCampanhasByTenant);

router.post(
  "/:tenantSlug/campanhas",
  ...daLoja,
  upload.single("img"),
  createCampanha
);

router.put(
  "/:tenantSlug/campanhas/:campanhaId",
  ...daLoja,
  upload.single("img"),
  updateCampanha
);

router.delete("/:tenantSlug/campanhas/:campanhaId", ...daLoja, deleteCampanha);

/**
 * AS QUATRO ROTAS EM QUE O `:tenantSlug` NAO E UMA LOJA.
 *
 * A tela de usuarios do painel chama estas quatro com o slug literal "all"
 * (`Users.tsx:192,463,603` e o modal de edicao, via `useApi.getUsers`,
 * `getRoles`, `getClaims` e `createUser`). O segmento esta na rota por
 * historico, nao por significado: os quatro controllers IGNORAM o
 * `:tenantSlug` e se escopam pelo usuario do token —
 *
 *   getAllRoles / getAllClaims  catalogos globais do sistema;
 *   findUsersByLoggedUserTenants  devolve as lojas DO TOKEN;
 *   createUser  confere o vinculo do chamador com CADA tenantId do corpo.
 *
 * Por isso aqui vai so o `verifyJWT`. O `exigirMembroDoTenant` procuraria uma
 * loja de slug "all", nao acharia, e devolveria 403 — a tela de usuarios
 * inteira (listar, abrir o modal, criar) parava de funcionar.
 */
router.get("/:tenantSlug/roles", verifyJWT, getAllRoles);
router.get("/:tenantSlug/claims", verifyJWT, getAllClaims);

//USERS
//
// As rotas sem :tenantSlug nao tem como usar o exigirMembroDoTenant — nao ha
// loja na URL para amarrar o chamador. Elas se defendem no controller: a
// lista sai do usuario do token, o toggle confere o vinculo de cada tenantId
// do corpo, e o findUserById exige loja em comum (ver userController).
router.get("/user/tenants", verifyJWT, findUserTenants);
router.get("/user/:userId", verifyJWT, findUserById);
router.get("/:tenantSlug/users", ...daLoja, findUsersWithOrders);
router.get("/:tenantSlug/usersTenant", verifyJWT, findUsersByLoggedUserTenants);
router.post("/:tenantSlug/users", verifyJWT, createUser);
router.put("/users/:userId/toggle-status", verifyJWT, toggleUserStatus);

// Rotas Vendas
router.post("/:tenantSlug/vendas", ...daLoja, createVenda);
router.put("/:tenantSlug/vendas/:vendaId/status", ...daLoja, alteraStatusVenda);
router.put("/:tenantSlug/vendas/:orderId/confirmar", ...daLoja, confirmaVenda);
router.put("/:tenantSlug/vendas/:id/cancelar", ...daLoja, cancelarVenda);

// Rotas Relatórios
router.get("/:tenantSlug/relatorios", ...daLoja, getRelatorioByData);
router.get("/:tenantSlug/resumo-relatorio", ...daLoja, getResumoRelatorio);
router.get("/:tenantSlug/dashboard", ...daLoja, getDashboardData);

// Rotas Formas de Pagamento
router.get("/:tenantSlug/formas-pagamento", ...daLoja, getAllFormasPagamento);
router.post(
  "/:tenantSlug/formas-pagamento",
  ...daLoja,
  criarNovaFormaPagamento
);
router.put(
  "/:tenantSlug/formas-pagamento/:formaPagamentoId",
  ...daLoja,
  editarFormaPagamento
);
router.delete(
  "/:tenantSlug/formas-pagamento/:formaPagamentoId",
  ...daLoja,
  deletarFormaPagamento
);
router.put(
  "/:tenantSlug/formas-pagamento/:formaPagamentoId/toggle-status",
  ...daLoja,
  toggleFormaPagamentoStatus
);

// Integracao iFood
//
// Disparo manual: sincronizar a cada alteracao de produto seria uma chamada
// ao iFood a cada salvamento no painel, e o lojista edita varios itens em
// sequencia. O botao deixa ele decidir quando o cardapio vai ao ar.
router.post(
  "/:tenantSlug/ifood/cardapio/sincronizar",
  verifyJWT,
  exigirMembroDoTenant,
  sincronizarCardapioIfood
);

// Estado da integracao desta loja: credenciais do servidor, vinculo, situacao
// da loja no iFood, cardapio publicado e pedidos recebidos.
router.get(
  "/:tenantSlug/ifood/integracao",
  verifyJWT,
  exigirMembroDoTenant,
  obterIntegracaoIfood
);

// As lojas que as credenciais deste servidor alcancam — a lista de onde o
// lojista escolhe a dele, em vez de digitar um UUID de cabeca.
router.get(
  "/:tenantSlug/ifood/merchants",
  verifyJWT,
  exigirMembroDoTenant,
  listarMerchantsDisponiveis
);

router.put(
  "/:tenantSlug/ifood/merchant",
  verifyJWT,
  exigirMembroDoTenant,
  vincularMerchantIfood
);

router.delete(
  "/:tenantSlug/ifood/merchant",
  verifyJWT,
  exigirMembroDoTenant,
  desvincularMerchantIfood
);

router.get(
  "/:tenantSlug/ifood/pedidos/:orderId/motivos-cancelamento",
  verifyJWT,
  exigirMembroDoTenant,
  listarMotivosDeCancelamento
);

// Rotas Insumos (estoque)
//
// exigirMembroDoTenant vem DEPOIS do verifyJWT (que popula req.user) e
// ANTES do controller. A ordem importa: com o middleware depois do
// controller o Express responde antes de barrar — e a pendencia 2.3
// registra quatro rotas de tenant abertas exatamente por isso.
router.get(
  "/:tenantSlug/insumos",
  verifyJWT,
  exigirMembroDoTenant,
  listarInsumos
);
router.post(
  "/:tenantSlug/insumos",
  verifyJWT,
  exigirMembroDoTenant,
  criarInsumo
);
router.put(
  "/:tenantSlug/insumos/:id",
  verifyJWT,
  exigirMembroDoTenant,
  atualizarInsumo
);
// Excluir so vale para insumo sem historico: o controller recusa com 409 e
// explica o motivo quando ha movimento no razao ou uso em receita de outro.
router.delete(
  "/:tenantSlug/insumos/:id",
  verifyJWT,
  exigirMembroDoTenant,
  excluirInsumo
);

// Rotas Ficha Técnica (estoque)
/** Catalogo das receitas existentes, para copiar de uma para outra. */
router.get("/:tenantSlug/fichas", verifyJWT, exigirMembroDoTenant, listarFichas);
router.get(
  "/:tenantSlug/products/:productId/ficha",
  verifyJWT,
  exigirMembroDoTenant,
  obterFicha
);
router.put(
  "/:tenantSlug/products/:productId/ficha",
  verifyJWT,
  exigirMembroDoTenant,
  salvarFicha
);
router.get(
  "/:tenantSlug/insumos/:insumoId/ficha",
  verifyJWT,
  exigirMembroDoTenant,
  obterFichaDeInsumo
);
router.put(
  "/:tenantSlug/insumos/:insumoId/ficha",
  verifyJWT,
  exigirMembroDoTenant,
  salvarFichaDeInsumo
);
// Busca reversa (leitura): em que receitas este insumo entra.
router.get(
  "/:tenantSlug/insumos/:insumoId/uso",
  verifyJWT,
  exigirMembroDoTenant,
  obterUsoDoInsumo
);

// Rotas Movimentos de Estoque (entrada, perda, ajuste, produção e extrato)
router.post(
  "/:tenantSlug/estoque/entrada",
  verifyJWT,
  exigirMembroDoTenant,
  registrarEntrada
);
router.post(
  "/:tenantSlug/estoque/perda",
  verifyJWT,
  exigirMembroDoTenant,
  registrarPerda
);
router.post(
  "/:tenantSlug/estoque/ajuste",
  verifyJWT,
  exigirMembroDoTenant,
  registrarAjuste
);
router.post(
  "/:tenantSlug/estoque/producao",
  verifyJWT,
  exigirMembroDoTenant,
  registrarProducao
);
router.get(
  "/:tenantSlug/estoque/movimentos",
  verifyJWT,
  exigirMembroDoTenant,
  listarMovimentos
);

// Rotas Fornecedores (estoque)
router.get(
  "/:tenantSlug/fornecedores",
  verifyJWT,
  exigirMembroDoTenant,
  listarFornecedores
);
router.post(
  "/:tenantSlug/fornecedores",
  verifyJWT,
  exigirMembroDoTenant,
  criarFornecedor
);
router.put(
  "/:tenantSlug/fornecedores/:id",
  verifyJWT,
  exigirMembroDoTenant,
  atualizarFornecedor
);
router.delete(
  "/:tenantSlug/fornecedores/:id",
  verifyJWT,
  exigirMembroDoTenant,
  excluirFornecedor
);

// Rotas de Saúde do Estoque (reconciliação e alertas)
router.get(
  "/:tenantSlug/estoque/reconciliacao",
  verifyJWT,
  exigirMembroDoTenant,
  getReconciliacao
);
// Plano de compra: "quero produzir N de cada" vira "compre isto". POST
// porque o plano vai no corpo — uma lista de produtos com quantidades nao
// cabe em query string sem virar ilegivel.
router.post(
  "/:tenantSlug/estoque/plano-de-compra",
  verifyJWT,
  exigirMembroDoTenant,
  planejarCompra
);

// Compras de insumo: a nota que chegou com a mercadoria. POST cria a compra
// E as entradas de estoque na mesma transacao — duas rotas separadas
// deixariam a nota gravada sem o estoque, ou o contrario.
router.post(
  "/:tenantSlug/estoque/compras",
  verifyJWT,
  exigirMembroDoTenant,
  registrarCompra
);
router.get(
  "/:tenantSlug/estoque/compras",
  verifyJWT,
  exigirMembroDoTenant,
  listarCompras
);
router.get(
  "/:tenantSlug/estoque/compras/:id",
  verifyJWT,
  exigirMembroDoTenant,
  obterCompra
);

// Custo de cada produto pelos precos cadastrados nos insumos. GET porque nao
// ha nada a enviar: a pergunta e sempre a mesma ("quanto custa cada item do
// cardapio hoje") e a resposta muda sozinha quando o estoque muda.
router.get(
  "/:tenantSlug/estoque/custo-dos-produtos",
  verifyJWT,
  exigirMembroDoTenant,
  custoDosProdutos
);

// O custo linha a linha da ficha de UM produto. Rota propria porque mandar o
// detalhamento de todos na rota acima engordaria quarenta produtos de payload
// para a tela que precisa de um.
router.get(
  "/:tenantSlug/estoque/custo-da-ficha/:productId",
  verifyJWT,
  exigirMembroDoTenant,
  custoDaFichaDoProduto
);

router.get(
  "/:tenantSlug/estoque/alertas",
  verifyJWT,
  exigirMembroDoTenant,
  getAlertas
);

// O estoque manda no cardapio? Decisao da loja, nao do saldo. PUT porque e um
// unico valor idempotente — mandar duas vezes o mesmo `fechar` nao muda nada.
router.put(
  "/:tenantSlug/estoque/fecha-cardapio",
  verifyJWT,
  exigirMembroDoTenant,
  definirEstoqueFechaCardapio
);

// ============================================================
// FINANCEIRO
// ============================================================
// Todas exigem membro do tenant: dinheiro da loja nao e dado de catalogo.
const fin = [verifyJWT, exigirMembroDoTenant] as const;

// Fluxo de caixa: realizado e previsto do periodo, ja juntando vendas,
// compras de insumo, lancamentos e as ocorrencias das dividas fixas.
router.get("/:tenantSlug/financeiro/fluxo", ...fin, obterFluxo);

// Contas a pagar. A baixa aceita uma conta ja gravada OU uma ocorrencia de
// divida fixa que ainda nao virou linha — e e ela que cria a linha.
router.get("/:tenantSlug/financeiro/contas", ...fin, listarContas);
router.post("/:tenantSlug/financeiro/contas/pagar", ...fin, pagarConta);
router.post("/:tenantSlug/financeiro/contas/:id/estornar", ...fin, estornarConta);

router.post("/:tenantSlug/financeiro/lancamentos", ...fin, criarLancamento);
router.put("/:tenantSlug/financeiro/lancamentos/:id", ...fin, atualizarLancamento);
router.delete("/:tenantSlug/financeiro/lancamentos/:id", ...fin, excluirLancamento);

// "Contei o caixa e deu isto." O GET devolve o saldo calculado ate o fim do
// dia conferido (`?dia=`, hoje por omissao) — nao o do periodo que a tela
// estiver mostrando — e o POST lanca a diferenca naquele mesmo dia. Os dois
// precisam receber a MESMA data, senao a diferenca sai de uma comparacao
// entre dias diferentes. A conta refaz no servidor: ver ajustarCaixa.
router.get("/:tenantSlug/financeiro/caixa/saldo", ...fin, obterSaldoDoCaixa);
router.post("/:tenantSlug/financeiro/caixa/ajuste", ...fin, ajustarCaixa);

router.get("/:tenantSlug/financeiro/despesas-fixas", ...fin, listarDespesasFixas);
router.post("/:tenantSlug/financeiro/despesas-fixas", ...fin, criarDespesaFixa);
router.put("/:tenantSlug/financeiro/despesas-fixas/:id", ...fin, atualizarDespesaFixa);
router.delete("/:tenantSlug/financeiro/despesas-fixas/:id", ...fin, excluirDespesaFixa);

// Resultado (DRE): por COMPETENCIA, nao por caixa. Uma loja pode ter lucro
// e nao ter dinheiro, e as duas telas existem para mostrar os dois numeros.
router.get("/:tenantSlug/financeiro/resultado", ...fin, obterResultado);

// Precificacao: custo variavel + rateio dos fixos + taxas + impostos +
// margem desejada = preco sugerido. Os percentuais entram no DIVISOR; a
// conta esta em services/financeiro/precificacao.ts.
router.get("/:tenantSlug/financeiro/precificacao", ...fin, obterPrecificacao);
router.put("/:tenantSlug/financeiro/precificacao/parametros", ...fin, salvarParametrosDePreco);

// Categorias do lojista. O PATCH existe por causa de UM campo: `proLabore`,
// que marca qual categoria e a retirada do dono. A DRE le essa marca para
// separar o pro-labore das outras despesas — sem ela, a retirada se esconde
// dentro de "despesas fixas" e nao da para saber se a loja vai mal ou se o
// dono esta tirando demais.
router.get("/:tenantSlug/financeiro/categorias", ...fin, listarCategorias);
router.post("/:tenantSlug/financeiro/categorias", ...fin, criarCategoria);
router.patch("/:tenantSlug/financeiro/categorias/:id", ...fin, atualizarCategoria);

// Prazo e taxa de cada canal e forma de pagamento: e o que faz a venda no
// credito virar dinheiro no dia certo e pelo valor certo.
router.get("/:tenantSlug/financeiro/recebimento", ...fin, listarRegras);
router.put("/:tenantSlug/financeiro/recebimento", ...fin, salvarRegra);
router.delete("/:tenantSlug/financeiro/recebimento/:id", ...fin, excluirRegra);

export default router;
