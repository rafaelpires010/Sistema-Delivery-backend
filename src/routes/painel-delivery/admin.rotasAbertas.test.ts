/**
 * As rotas do painel que estavam ABERTAS para a internet.
 *
 * O `verifyJWT` estava registrado como ULTIMO argumento do `router.put(...)`,
 * depois do controller. O Express chama os handlers na ordem em que foram
 * dados: o controller respondia primeiro, e a resposta ja enviada fazia o
 * `verifyJWT` nao barrar coisa nenhuma. Nome e cores da loja, horario de
 * funcionamento, zona e preco de entrega, endereco, preco de produto, nome de
 * categoria e os banners do topo do cardapio eram reescritos sem token.
 *
 * O teste bate no servidor DE VERDADE, sem cabecalho `Authorization`, porque e
 * a unica forma de provar a ordem dos handlers: chamar o controller direto nao
 * passa pela tabela de rotas, que e justamente onde morava o defeito. Depois
 * de cada tentativa a linha do banco e conferida — 401 com o dado alterado
 * continuaria sendo um estrago.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { prismaTest } from "../../test/db";
import adminRouter from "./admin";
import { verifyJWT } from "../../middlewares/jwt";

const SLUG = "test-rota-aberta";

let servidor: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use("/admin", adminRouter);
  await new Promise<void>((pronto) => {
    servidor = app.listen(0, "127.0.0.1", pronto);
  });
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/admin`;
});

afterAll(async () => {
  await new Promise<void>((pronto) => servidor.close(() => pronto()));
});

/** Apaga a loja de teste respeitando as chaves estrangeiras. */
async function limparLoja() {
  const loja = await prismaTest.tenant.findUnique({ where: { slug: SLUG } });
  if (!loja) return;
  await prismaTest.banner.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: loja.id } });
  await prismaTest.zone.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.tenantInfo.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.tenantFuncionamento.deleteMany({
    where: { tenantId: loja.id },
  });
  await prismaTest.userTenant.deleteMany({ where: { tenantId: loja.id } });
  await prismaTest.tenant.delete({ where: { id: loja.id } });
}

/** Uma loja completa: layout, informacoes, horario, zona, cardapio e banner. */
async function montarLoja() {
  await limparLoja();

  const loja = await prismaTest.tenant.create({
    data: {
      slug: SLUG,
      nome: "Loja Original",
      main_color: "#111111",
      OnClose: false,
    },
  });

  await prismaTest.tenantInfo.create({
    data: {
      tenantId: loja.id,
      cnpj: "00000000000191",
      telefone: "11999990000",
      cep: "01001000",
      rua: "Rua Original",
      numero: "10",
      bairro: "Centro",
      cidade: "Sao Paulo",
      estado: "SP",
      latitude: -23.55,
      longitude: -46.63,
    },
  });

  await prismaTest.tenantFuncionamento.create({
    data: {
      tenantId: loja.id,
      segOpen: "08:00", segClose: "18:00",
      terOpen: "08:00", terClose: "18:00",
      quarOpen: "08:00", quarClose: "18:00",
      quinOpen: "08:00", quinClose: "18:00",
      sexOpen: "08:00", sexClose: "18:00",
      sabOpen: "08:00", sabClose: "18:00",
      domOpen: "08:00", domClose: "18:00",
    },
  });

  await prismaTest.zone.create({
    data: {
      tenantId: loja.id,
      maxDistanceKm: 10,
      fixedFee: 7,
      fixedDistanceKm: 3,
      additionalKmFee: 2,
    },
  });

  const categoria = await prismaTest.category.create({
    data: { id_tenant: loja.id, nome: "Lanches" },
  });
  const produto = await prismaTest.product.create({
    data: {
      id_tenant: loja.id,
      id_category: categoria.id,
      nome: "Burguer Original",
      preco: 35,
    },
  });
  const banner = await prismaTest.banner.create({
    data: { id_tenant: loja.id, img: "https://exemplo/original.png" },
  });

  return { loja, categoria, produto, banner };
}

/** Requisicao SEM `Authorization`: e o invasor anonimo. */
function semToken(caminho: string, metodo: string, corpo?: unknown) {
  return fetch(`${base}${caminho}`, {
    method: metodo,
    headers: corpo ? { "Content-Type": "application/json" } : undefined,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
}

describe("rotas do painel com verifyJWT depois do controller", () => {
  let cenario: Awaited<ReturnType<typeof montarLoja>>;

  beforeEach(async () => {
    cenario = await montarLoja();
  });

  afterAll(async () => {
    await limparLoja();
  });

  it("nao deixa trocar o layout da loja sem token", async () => {
    const r = await semToken(
      `/${SLUG}/layout/${cenario.loja.id}`,
      "PUT",
      { nome: "Loja Invadida", main_color: "#ff0000" }
    );

    expect(r.status).toBe(401);
    const depois = await prismaTest.tenant.findUnique({
      where: { id: cenario.loja.id },
    });
    expect(depois?.nome).toBe("Loja Original");
    expect(depois?.main_color).toBe("#111111");
  });

  it("nao deixa trocar as informacoes da loja sem token", async () => {
    const r = await semToken(`/${SLUG}/infos/${cenario.loja.id}`, "PUT", {
      telefone: "11000000000",
      whatsapp: "11000000000",
    });

    expect(r.status).toBe(401);
    const depois = await prismaTest.tenantInfo.findUnique({
      where: { tenantId: cenario.loja.id },
    });
    expect(depois?.telefone).toBe("11999990000");
  });

  it("nao deixa trocar a zona e o preco de entrega sem token", async () => {
    const r = await semToken(`/${SLUG}/zones/${cenario.loja.id}`, "PUT", {
      fixedFee: 0,
      maxDistanceKm: 999,
    });

    expect(r.status).toBe(401);
    const depois = await prismaTest.zone.findUnique({
      where: { tenantId: cenario.loja.id },
    });
    expect(depois?.fixedFee).toBe(7);
    expect(depois?.maxDistanceKm).toBe(10);
  });

  it("nao deixa trocar o horario de funcionamento sem token", async () => {
    const r = await semToken(
      `/${SLUG}/funcionamento/${cenario.loja.id}`,
      "PUT",
      { segOpen: "23:58", segClose: "23:59" }
    );

    expect(r.status).toBe(401);
    const depois = await prismaTest.tenantFuncionamento.findUnique({
      where: { tenantId: cenario.loja.id },
    });
    expect(depois?.segOpen).toBe("08:00");
    expect(depois?.segClose).toBe("18:00");
  });

  it("nao deixa trocar o endereco da loja sem token", async () => {
    const r = await semToken(`/${SLUG}/endereco/${cenario.loja.id}`, "PUT", {
      rua: "Rua Invadida",
      latitude: 0,
      longitude: 0,
    });

    expect(r.status).toBe(401);
    const depois = await prismaTest.tenantInfo.findUnique({
      where: { tenantId: cenario.loja.id },
    });
    expect(depois?.rua).toBe("Rua Original");
    expect(depois?.latitude).toBe(-23.55);
  });

  it("nao deixa renomear categoria sem token", async () => {
    const r = await semToken(
      `/${SLUG}/categories/${cenario.categoria.id}`,
      "PUT",
      { nome: "Categoria Invadida" }
    );

    expect(r.status).toBe(401);
    const depois = await prismaTest.category.findUnique({
      where: { id: cenario.categoria.id },
    });
    expect(depois?.nome).toBe("Lanches");
  });

  it("nao deixa mudar o preco de um produto sem token", async () => {
    const r = await semToken(
      `/${SLUG}/products/${cenario.produto.id}`,
      "PUT",
      { nome: "Burguer Invadido", preco: 0.01 }
    );

    expect(r.status).toBe(401);
    const depois = await prismaTest.product.findUnique({
      where: { id: cenario.produto.id },
    });
    expect(depois?.nome).toBe("Burguer Original");
    expect(depois?.preco).toBe(35);
  });

  // A pior das nove: upload de arquivo sem autenticacao nenhuma. Quem
  // alcancava esta rota gravava imagem no bucket da loja e a punha no topo
  // do cardapio que o cliente ve.
  it("nao deixa criar banner sem token", async () => {
    const antes = await prismaTest.banner.count({
      where: { id_tenant: cenario.loja.id },
    });

    const r = await semToken(`/${SLUG}/banners`, "POST", {
      img: "https://invasor/banner.png",
    });

    expect(r.status).toBe(401);
    expect(
      await prismaTest.banner.count({ where: { id_tenant: cenario.loja.id } })
    ).toBe(antes);
  });

  it("nao deixa listar os banners do painel sem token", async () => {
    const r = await semToken(`/${SLUG}/banners`, "GET");

    expect(r.status).toBe(401);
    expect(await r.json()).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: cenario.banner.id }),
      ])
    );
  });
});

/**
 * A regra geral, para o defeito nao voltar numa rota nova.
 *
 * Ler a tabela de rotas e barato e pega o erro em qualquer rota do arquivo,
 * inclusive nas que ninguem lembrou de testar uma a uma.
 */
describe("tabela de rotas do painel", () => {
  const rotas = (adminRouter as any).stack
    .filter((camada: any) => camada.route)
    .map((camada: any) => ({
      metodo: Object.keys(camada.route.methods)[0].toUpperCase(),
      caminho: camada.route.path,
      handlers: camada.route.stack.map((h: any) => h.handle),
    }));

  it("nunca registra verifyJWT como ultimo handler", () => {
    for (const rota of rotas) {
      const ultimo = rota.handlers[rota.handlers.length - 1];
      expect(ultimo, `${rota.metodo} ${rota.caminho}`).not.toBe(verifyJWT);
    }
  });

  /**
   * As UNICAS rotas do painel que podem nao ter `verifyJWT`.
   *
   * A lista e fechada de proposito. A versao anterior deste teste pulava
   * (`continue`) a rota em que o `verifyJWT` nao aparecia — que e exatamente
   * a forma do defeito que eu tinha achado a mao em
   * GET /:tenantSlug/complements/:complementsId/products, registrada sem
   * autenticacao nenhuma. Um teste que dispensa a rota sem middleware nao
   * cobre nada; ele so nao reclama.
   */
  const ABERTAS_DE_PROPOSITO = ["POST /signin", "GET /ping"];

  it("poe verifyJWT antes do controller em TODA rota que nao e aberta", () => {
    for (const rota of rotas) {
      const nome = `${rota.metodo} ${rota.caminho}`;
      if (ABERTAS_DE_PROPOSITO.includes(nome)) continue;

      const posicao = rota.handlers.indexOf(verifyJWT);
      expect(posicao, `${nome}: sem verifyJWT`).toBeGreaterThanOrEqual(0);
      expect(
        posicao,
        `${nome}: verifyJWT depois do controller`
      ).toBeLessThan(rota.handlers.length - 1);
    }
  });

  it("so estas rotas do painel ficam sem verifyJWT", () => {
    const semAutenticacao = rotas
      .filter((r: any) => !r.handlers.includes(verifyJWT))
      .map((r: any) => `${r.metodo} ${r.caminho}`)
      .sort();

    expect(semAutenticacao).toEqual([...ABERTAS_DE_PROPOSITO].sort());
  });
});
