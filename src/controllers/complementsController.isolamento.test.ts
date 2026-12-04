/**
 * Uma loja nao alcanca o grupo de complementos da outra.
 *
 * O id do grupo e global e viaja na URL; o slug tambem. Enquanto as rotas de
 * `/groups` tinham so `verifyJWT` — que prova que o token vale, nao que o
 * dono dele e desta loja — e os controllers escreviam por `where: { id }`,
 * qualquer lojista logado reescrevia, desligava ou apagava o grupo de
 * qualquer outra loja. Estes testes cobrem as duas metades da tranca: o
 * middleware na rota e o `id_tenant` dentro da consulta.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import adminRouter from "../routes/painel-delivery/admin";
import {
  definirProdutosDoGrupo,
  deleteComplementsGroup,
  getComplementsGroupById,
  toggleComplementsGroupStatus,
  updateComplementsGroup,
} from "./complementsController";

function mockRes() {
  const res: any = {};
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  res.send = (body?: any) => {
    if (res.statusCode === undefined) res.statusCode = 200;
    res.body = body;
    return res;
  };
  return res;
}

const SLUG_A = "test-isolamento-a";
const SLUG_B = "test-isolamento-b";

async function loja(slug: string) {
  const t = await prismaTest.tenant.upsert({
    where: { slug },
    update: {},
    create: { slug, nome: "T", main_color: "#000", OnClose: false },
  });
  await prismaTest.complement.deleteMany({
    where: { complements: { id_tenant: t.id } },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: t.id } });
  await prismaTest.product.deleteMany({ where: { id_tenant: t.id } });
  await prismaTest.category.deleteMany({ where: { id_tenant: t.id } });
  return t;
}

/** Duas lojas; o grupo (com uma opcao) e o produto moram na loja B. */
async function cenario() {
  const a = await loja(SLUG_A);
  const b = await loja(SLUG_B);

  const categoria = await prismaTest.category.create({
    data: { id_tenant: b.id, nome: "Lanches" },
  });
  const produtoDeB = await prismaTest.product.create({
    data: { id_tenant: b.id, id_category: categoria.id, nome: "Lanche B", preco: 30 },
  });
  const grupoDeB = await prismaTest.complements.create({
    data: {
      id_tenant: b.id,
      nome: "Molhos da loja B",
      titulo: "Escolha seu molho",
      ativo: true,
      destaque: false,
      min_escolha: 0,
      max_escolha: 1,
    },
  });

  const categoriaDeA = await prismaTest.category.create({
    data: { id_tenant: a.id, nome: "Lanches" },
  });
  const produtoDeA = await prismaTest.product.create({
    data: { id_tenant: a.id, id_category: categoriaDeA.id, nome: "Lanche A", preco: 20 },
  });

  return { a, b, grupoDeB, produtoDeB, produtoDeA };
}

/** O estado do grupo que os testes comparam antes e depois da tentativa. */
const estadoDoGrupo = (id: number) =>
  prismaTest.complements.findUnique({
    where: { id },
    include: { products: { select: { id: true } } },
  });

/** Requisicao do lojista da loja A apontando para o grupo da loja B. */
const comoLojaA = (grupoId: number, body: any = {}) =>
  ({
    params: { tenantSlug: SLUG_A, groupId: String(grupoId) },
    body,
  }) as any;

describe("grupo de complementos de outra loja", () => {
  beforeEach(async () => {
    await cenario();
  });

  it("nao e lido pelo slug da loja A", async () => {
    const { grupoDeB } = await cenario();
    const res = mockRes();

    await getComplementsGroupById(comoLojaA(grupoDeB.id), res);

    expect(res.statusCode).toBe(404);
  });

  it("nao e reescrito pelo slug da loja A", async () => {
    const { grupoDeB } = await cenario();
    const res = mockRes();

    await updateComplementsGroup(
      comoLojaA(grupoDeB.id, { nome: "Sequestrado", destaque: true, min_escolha: 1 }),
      res
    );

    expect(res.statusCode).toBe(404);
    const depois = await estadoDoGrupo(grupoDeB.id);
    expect(depois?.nome).toBe("Molhos da loja B");
    expect(depois?.destaque).toBe(false);
    expect(depois?.min_escolha).toBe(0);
  });

  it("nao e apagado pelo slug da loja A", async () => {
    const { grupoDeB, produtoDeB } = await cenario();
    await prismaTest.complement.create({
      data: { complementsId: grupoDeB.id, productId: produtoDeB.id },
    });
    const res = mockRes();

    await deleteComplementsGroup(comoLojaA(grupoDeB.id), res);

    expect(res.statusCode).toBe(404);
    expect(await estadoDoGrupo(grupoDeB.id)).not.toBeNull();
    // Nem o grupo nem as opcoes dele: o `deleteMany` dos itens corria antes
    // de qualquer checagem e esvaziava o grupo alheio mesmo quando o delete
    // do grupo falhava.
    expect(
      await prismaTest.complement.count({ where: { complementsId: grupoDeB.id } })
    ).toBe(1);
  });

  it("nao e desligado pelo slug da loja A", async () => {
    const { grupoDeB } = await cenario();
    const res = mockRes();

    await toggleComplementsGroupStatus(comoLojaA(grupoDeB.id), res);

    expect(res.statusCode).toBe(404);
    expect((await estadoDoGrupo(grupoDeB.id))?.ativo).toBe(true);
  });

  it("nao recebe produtos pelo slug da loja A", async () => {
    const { grupoDeB, produtoDeA } = await cenario();
    const res = mockRes();

    await definirProdutosDoGrupo(
      comoLojaA(grupoDeB.id, { productIds: [produtoDeA.id] }),
      res
    );

    expect(res.statusCode).toBe(404);
    expect((await estadoDoGrupo(grupoDeB.id))?.products).toEqual([]);
  });
});

/**
 * A outra metade: o portao na rota.
 *
 * O `id_tenant` nas consultas recusa o id alheio, mas quem decide se o
 * chamador e desta loja e o `exigirMembroDoTenant`. Ler a tabela de rotas e
 * a unica forma barata de fixar isso — sem ele, todo teste acima continua
 * passando e a rota volta a aceitar o token de qualquer lojista.
 */
describe("rotas de /groups exigem membro do tenant", () => {
  const rotasDeGrupo = (adminRouter as any).stack
    .filter((camada: any) => camada.route?.path?.includes("/groups"))
    .map((camada: any) => ({
      metodo: Object.keys(camada.route.methods)[0],
      caminho: camada.route.path,
      handlers: camada.route.stack.map((h: any) => h.handle.name),
    }));

  it("cobre as sete rotas de grupo", () => {
    expect(rotasDeGrupo).toHaveLength(7);
  });

  it("tem exigirMembroDoTenant logo depois do verifyJWT", () => {
    for (const rota of rotasDeGrupo) {
      expect(rota.handlers.slice(0, 2), `${rota.metodo} ${rota.caminho}`).toEqual([
        "verifyJWT",
        "exigirMembroDoTenant",
      ]);
    }
  });
});
