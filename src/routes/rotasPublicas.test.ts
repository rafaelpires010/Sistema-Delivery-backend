/**
 * As rotas montadas na RAIZ do servidor.
 *
 * Elas servem a vitrine, e por isso a maioria e aberta de proposito — o
 * cliente que ainda nao tem conta precisa ver o cardapio e fechar pedido.
 * Mas "a maioria" nao e "todas", e tres escritas tinham escapado junto com as
 * leituras:
 *
 *   PUT    /:tenantSlug/orders/:orderId/status   sem middleware nenhum
 *   POST   /:tenantSlug/products                 sem middleware nenhum
 *   DELETE /:tenantSlug/products/:productId      sem middleware nenhum
 *
 * O teste de tabela de rotas que eu tinha escrito nao as pegou porque so
 * olhava `painel-delivery/admin.ts`. Este aqui olha os onze routers da raiz,
 * e a lista de rotas abertas e FECHADA: uma rota nova so entra nela por
 * decisao de alguem, escrita com o motivo ao lado.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { prismaTest } from "../test/db";
import { verifyJWT } from "../middlewares/jwt";
import { exigirMembroDoTenant } from "../middlewares/tenantMembership";
import { createUser } from "../controllers/userController";

import tenantRoutes from "./tenantRouter";
import productRoutes from "./productRouter";
import categoriesRouter from "./categoriesRouter";
import orderRouter from "./orderRouter";
import addressRouter from "./addressRouter";
import auth from "./auth";
import shippingRoutes from "./shippingRoutes";
import bannerRoute from "./bannerRoute";
import cupomRouter from "./cupomRouter";
import formaPagamentoRouter from "./formaPagamentoRouter";
import vendasRouter from "./vendasRouter";
import agenteDeImpressao from "./agenteDeImpressao";
import superAdminRoutes from "./painel-adm/superAdmin";

/** Os mesmos routers que `server.ts` monta em "/", na mesma ordem. */
const ROTEADORES_DA_RAIZ: [string, any][] = [
  ["tenantRouter", tenantRoutes],
  ["productRouter", productRoutes],
  ["categoriesRouter", categoriesRouter],
  ["orderRouter", orderRouter],
  ["addressRouter", addressRouter],
  ["auth", auth],
  ["shippingRoutes", shippingRoutes],
  ["bannerRoute", bannerRoute],
  ["cupomRouter", cupomRouter],
  ["formaPagamentoRouter", formaPagamentoRouter],
  ["vendasRouter", vendasRouter],
];

/**
 * ABERTAS DE PROPOSITO, com o motivo.
 *
 * Tudo o que a vitrine precisa antes de o visitante ter conta. Qualquer rota
 * da raiz fora desta lista tem de exigir `verifyJWT`.
 */
const ABERTAS: Record<string, string> = {
  "GET /:tenantSlug": "vitrine: os dados da loja",
  "GET /:tenantSlug/toggleOpenClose": "vitrine: a loja esta aberta?",
  "GET /:tenantSlug/products": "cardapio publico",
  "GET /:tenantSlug/products/:productId": "cardapio publico",
  "GET /:tenantSlug/categories": "cardapio publico",
  "GET /:tenantSlug/categories/:categoryId": "cardapio publico",
  "GET /:tenantSlug/banners": "vitrine: os banners do topo",
  "GET /:tenantSlug/formas-pagamento": "checkout: as formas aceitas",
  "POST /:tenantSlug/cupomValidate/:codigo": "checkout: validar o cupom",
  "POST /calculate-shipping": "checkout: o frete ate o endereco digitado",
  "POST /:tenantSlug/orders": "checkout: o cliente fecha pedido sem conta",
  "POST /:tenantSlug/vendas":
    "checkout: a venda que nasce do pedido do convidado (ver pendencia no relatorio)",
  "GET /:tenantSlug/guest-order":
    "o convidado acompanha o proprio pedido pelo token da URL",
  "GET /ping": "health check",
  "POST /signin": "e aqui que o token nasce",
  "POST /signup": "cadastro do cliente da vitrine",
  "POST /auth/request-password-reset": "quem esqueceu a senha nao tem token",
  "POST /auth/reset-password": "idem, e o token vai no corpo",
};

/** O mesmo levantamento, para qualquer roteador. */
const rotasDe = (nome: string, roteador: any) =>
  roteador.stack
    .filter((camada: any) => camada.route)
    .map((camada: any) => ({
      roteador: nome,
      metodo: Object.keys(camada.route.methods)[0].toUpperCase(),
      caminho: camada.route.path as string,
      handlers: camada.route.stack.map((h: any) => h.handle),
    }));

const rotasDaRaiz = ROTEADORES_DA_RAIZ.flatMap(([nome, roteador]) =>
  rotasDe(nome, roteador)
);

describe("tabela de rotas da raiz", () => {
  it("toda rota fora da lista de abertas exige verifyJWT", () => {
    for (const rota of rotasDaRaiz) {
      const nome = `${rota.metodo} ${rota.caminho}`;
      if (nome in ABERTAS) continue;

      const posicao = rota.handlers.indexOf(verifyJWT);
      expect(
        posicao,
        `${rota.roteador}: ${nome} sem verifyJWT e fora da lista de abertas`
      ).toBeGreaterThanOrEqual(0);
      expect(
        posicao,
        `${rota.roteador}: ${nome} com verifyJWT depois do controller`
      ).toBeLessThan(rota.handlers.length - 1);
    }
  });

  it("nenhuma rota aberta escreve sem ser o caminho do cliente", () => {
    const escritasAbertas = rotasDaRaiz
      .filter((r: any) => {
        const nome = `${r.metodo} ${r.caminho}`;
        return nome in ABERTAS && r.metodo !== "GET";
      })
      .map((r: any) => `${r.metodo} ${r.caminho}`)
      .sort();

    // As cinco escritas abertas sao o checkout e a autenticacao. Nenhuma
    // outra entra sem alguem escrever o motivo na lista acima.
    expect(escritasAbertas).toEqual([
      "POST /:tenantSlug/cupomValidate/:codigo",
      "POST /:tenantSlug/orders",
      "POST /:tenantSlug/vendas",
      "POST /auth/request-password-reset",
      "POST /auth/reset-password",
      "POST /calculate-shipping",
      "POST /signin",
      "POST /signup",
    ]);
  });

  it("as escritas de produto da raiz exigem membro da loja", () => {
    const escritas = rotasDaRaiz.filter(
      (r: any) =>
        r.roteador === "productRouter" && r.metodo !== "GET"
    );

    expect(escritas).toHaveLength(2);
    for (const rota of escritas) {
      expect(
        rota.handlers.slice(0, 2),
        `${rota.metodo} ${rota.caminho}`
      ).toEqual([verifyJWT, exigirMembroDoTenant]);
    }
  });

  it("a mudanca de status de pedido exige membro da loja", () => {
    const rota = rotasDaRaiz.find(
      (r: any) => r.caminho === "/:tenantSlug/orders/:orderId/status"
    );

    expect(rota).toBeDefined();
    expect(rota!.handlers.slice(0, 2)).toEqual([
      verifyJWT,
      exigirMembroDoTenant,
    ]);
  });

  /**
   * O agente de impressao nao entra na conta acima: ele nao e uma pessoa e
   * nao tem JWT. A autenticacao dele e um `router.use` com o token da loja,
   * antes das tres rotas — e e ESSA camada que precisa existir.
   */
  it("o agente de impressao autentica por router.use, nao por rota", () => {
    const camadas = (agenteDeImpressao as any).stack;
    const porta = camadas.find(
      (c: any) => !c.route && c.handle?.name === "autenticarAgente"
    );

    expect(porta, "o router.use(autenticarAgente) sumiu").toBeDefined();
    expect(camadas.indexOf(porta)).toBe(0);
  });
});

/**
 * E as tres, batidas de verdade, sem token.
 *
 * A tabela de rotas prova o registro; isto prova a resposta.
 */
describe("escritas da raiz sem token", () => {
  const SLUG = "test-raiz-aberta";
  let servidor: Server;
  let base: string;
  let cenario: {
    loja: { id: number };
    categoria: { id: number };
    produto: { id: number };
    pedido: { id: number };
  };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/", productRoutes, orderRouter);
    await new Promise<void>((pronto) => {
      servidor = app.listen(0, "127.0.0.1", pronto);
    });
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((pronto) => servidor.close(() => pronto()));
    await limpar();
  });

  async function limpar() {
    const loja = await prismaTest.tenant.findUnique({ where: { slug: SLUG } });
    if (!loja) return;
    await prismaTest.order_Status.deleteMany({
      where: { order: { id_tenant: loja.id } },
    });
    await prismaTest.order.deleteMany({ where: { id_tenant: loja.id } });
    await prismaTest.formasPagamento.deleteMany({
      where: { tenantId: loja.id },
    });
    await prismaTest.product.deleteMany({ where: { id_tenant: loja.id } });
    await prismaTest.category.deleteMany({ where: { id_tenant: loja.id } });
    await prismaTest.tenant.delete({ where: { id: loja.id } });
  }

  beforeEach(async () => {
    await limpar();
    const loja = await prismaTest.tenant.create({
      data: { slug: SLUG, nome: "Loja Raiz", main_color: "#000", OnClose: false },
    });
    const categoria = await prismaTest.category.create({
      data: { id_tenant: loja.id, nome: "Lanches" },
    });
    const produto = await prismaTest.product.create({
      data: {
        id_tenant: loja.id,
        id_category: categoria.id,
        nome: "Burguer da raiz",
        preco: 30,
      },
    });
    const forma = await prismaTest.formasPagamento.create({
      data: { tenantId: loja.id, nome: "Dinheiro", tipo: "DINHEIRO" },
    });
    const pedido = await prismaTest.order.create({
      data: {
        id_tenant: loja.id,
        formaPagamentoId: forma.id,
        troco: 0,
        shippingPrice: 0,
        preco: 30,
        subtotal: 30,
        status: "pending",
        origem: "DELIVERY",
        tempo_estimado: 30,
      },
    });
    cenario = { loja, categoria, produto, pedido };
  });

  const semToken = (caminho: string, metodo: string, corpo?: unknown) =>
    fetch(`${base}${caminho}`, {
      method: metodo,
      headers: corpo ? { "Content-Type": "application/json" } : undefined,
      body: corpo ? JSON.stringify(corpo) : undefined,
    });

  /**
   * A pior das tres: cancelar roda `estornarPedido` dentro da transacao e
   * grava linhas no razao de estoque, que e append-only — um trigger barra a
   * remocao. O estrago de um cancelamento anonimo nao se desfaz.
   */
  it("nao deixa mudar o status de um pedido sem token", async () => {
    const r = await semToken(
      `/${SLUG}/orders/${cenario.pedido.id}/status`,
      "PUT",
      { status: "cancelled" }
    );

    expect(r.status).toBe(401);
    const pedido = await prismaTest.order.findUnique({
      where: { id: cenario.pedido.id },
    });
    expect(pedido?.status).toBe("pending");
    expect(
      await prismaTest.stockMovement.count({
        where: { orderId: cenario.pedido.id },
      })
    ).toBe(0);
  });

  it("nao deixa cadastrar produto sem token", async () => {
    const antes = await prismaTest.product.count({
      where: { id_tenant: cenario.loja.id },
    });

    // A categoria e a de verdade: com um id qualquer o controller pararia
    // em 404 por outro motivo, e o teste passaria a confirmar a validacao em
    // vez da autenticacao. Assim, sem a correcao, o produto e CRIADO.
    const r = await semToken(`/${SLUG}/products`, "POST", {
      nome: "Produto do invasor",
      id_category: String(cenario.categoria.id),
      preco: "1",
    });

    expect(r.status).toBe(401);
    expect(
      await prismaTest.product.count({ where: { id_tenant: cenario.loja.id } })
    ).toBe(antes);
  });

  it("nao deixa apagar produto sem token", async () => {
    const r = await semToken(
      `/${SLUG}/products/${cenario.produto.id}`,
      "DELETE"
    );

    expect(r.status).toBe(401);
    const produto = await prismaTest.product.findUnique({
      where: { id: cenario.produto.id },
    });
    expect(produto?.nome).toBe("Burguer da raiz");
  });

  // E as leituras continuam abertas: fechar a escrita nao pode tirar o
  // cardapio do ar para quem nao tem conta.
  it("deixa a vitrine ler o cardapio sem token", async () => {
    const r = await semToken(`/${SLUG}/products`, "GET");

    expect(r.status).toBe(200);
    const corpo = (await r.json()) as any[];
    expect(corpo.map((p) => p.nome)).toContain("Burguer da raiz");
  });
});

/**
 * O MESMO INVARIANTE, PARA `/super-admin`.
 *
 * `server.ts:81` monta `superAdminRoutes` em "/super-admin" — FORA dos onze
 * roteadores da raiz que a tabela acima enumera, e fora de "/admin". Era um
 * roteador inteiro sem invariante nenhum, e nele havia quatro rotas sem
 * autenticacao de especie alguma.
 *
 * A forma e a mesma de cima: lista FECHADA, rota nova fora dela faz o teste
 * falhar. A diferenca e o que a lista significa aqui — nao "aberta de
 * proposito", mas DIVIDA CONHECIDA, escrita para nao passar despercebida.
 */
const ABERTAS_SUPER_ADMIN: Record<string, string> = {
  "POST /signin": "e aqui que o token do super admin nasce",

  // ------------------------------------------------------------------
  // DIVIDA CONHECIDA: as quatro rotas de faturamento nao exigem token.
  //
  // O `:userId` vem da URL e nenhuma delas confere quem pede — a leitura
  // expoe mensalidade, implantacao e faturamento de qualquer usuario da
  // plataforma, e `PUT /faturamento/:userId` REESCREVE esses valores para
  // qualquer um na internet.
  //
  // Nao foram fechadas nesta tarefa de proposito: fechar muda o
  // comportamento do painel super-admin, que e outra tela e outro risco de
  // regressao. Este teste existe para que a divida fique visivel e para que
  // ninguem ACRESCENTE uma quinta rota aberta sem reparar.
  // ------------------------------------------------------------------
  "GET /faturamento/:userId": "divida conhecida: leitura sem token",
  "PUT /faturamento/:userId": "divida conhecida: ESCRITA sem token",
  "GET /faturamento-total/:userId": "divida conhecida: leitura sem token",
  "GET /faturamento-growth/:userId": "divida conhecida: leitura sem token",
};

const rotasDoSuperAdmin = rotasDe("superAdmin", superAdminRoutes);

describe("tabela de rotas de /super-admin", () => {
  it("toda rota fora da lista de abertas exige verifyJWT", () => {
    for (const rota of rotasDoSuperAdmin) {
      const nome = `${rota.metodo} ${rota.caminho}`;
      if (nome in ABERTAS_SUPER_ADMIN) continue;

      const posicao = rota.handlers.indexOf(verifyJWT);
      expect(
        posicao,
        `${rota.roteador}: ${nome} sem verifyJWT e fora da lista de abertas`
      ).toBeGreaterThanOrEqual(0);
      expect(
        posicao,
        `${rota.roteador}: ${nome} com verifyJWT depois do controller`
      ).toBeLessThan(rota.handlers.length - 1);
    }
  });

  /**
   * A lista de abertas e fechada pelos DOIS lados: a de cima garante que
   * nenhuma rota nova escape do verifyJWT, esta garante que a lista nao
   * engorde sem alguem escrever o motivo. Hoje sao cinco: o signin e as
   * quatro de faturamento, que sao divida.
   */
  it("nenhuma rota aberta alem das cinco conhecidas", () => {
    const abertas = rotasDoSuperAdmin
      .filter((r: any) => !r.handlers.includes(verifyJWT))
      .map((r: any) => `${r.metodo} ${r.caminho}`)
      .sort();

    expect(abertas).toEqual([
      "GET /faturamento-growth/:userId",
      "GET /faturamento-total/:userId",
      "GET /faturamento/:userId",
      "POST /signin",
      "PUT /faturamento/:userId",
    ]);
  });

  /**
   * `POST /super-admin/create-user` e o MESMO `createUser` do painel, que
   * deixou de confiar no `decoded.id` e passou a conferir o vinculo de quem
   * chama com cada `tenantId` do corpo. Fechar o controller fechou as duas
   * rotas de uma vez; este teste prende a ligacao, para que ninguem
   * desamarre uma da outra sem perceber.
   */
  it("o create-user do super-admin e o mesmo controller do painel", () => {
    const rota = rotasDoSuperAdmin.find(
      (r: any) => `${r.metodo} ${r.caminho}` === "POST /create-user"
    );

    expect(rota).toBeDefined();
    expect(rota!.handlers[0]).toBe(verifyJWT);
    expect(rota!.handlers[rota!.handlers.length - 1]).toBe(createUser);
  });
});
