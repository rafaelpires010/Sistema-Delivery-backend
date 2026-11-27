import { describe, it, expect, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prismaTest, limparEstoque } from "../test/db";
import { createProduct } from "./productController";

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
  return res;
}

const SLUG = "test-duplicar";

/**
 * Cenario: um Cheddar Bacon com foto, receita de dois insumos e um grupo de
 * complementos — o produto "completo" que se quer duplicar para criar o
 * Duplo Cheddar Bacon sem refazer tudo a mao.
 */
async function cenario() {
  const tenant = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });

  await prismaTest.product.deleteMany({ where: { id_tenant: tenant.id } });
  const categoria = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "Lanches" },
  });

  const blend = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Blend", unidadeBase: "un" },
  });
  const queijo = await prismaTest.insumo.create({
    data: { tenantId: tenant.id, nome: "Queijo", unidadeBase: "g" },
  });

  const origem = await prismaTest.product.create({
    data: {
      id_tenant: tenant.id,
      id_category: categoria.id,
      nome: "Cheddar Bacon",
      preco: 36.9,
      descricao: "Pao, blend e queijo",
      img: "https://cdn.exemplo.com/fotos/cheddar.jpg",
    },
  });

  await prismaTest.fichaTecnica.create({
    data: {
      tenantId: tenant.id,
      productId: origem.id,
      itens: {
        create: [
          { insumoId: blend.id, quantidade: new Prisma.Decimal(1) },
          { insumoId: queijo.id, quantidade: new Prisma.Decimal(40) },
        ],
      },
    },
  });

  return { tenant, categoria, origem, blend, queijo };
}

const req = (body: any, file?: any) =>
  ({ params: { tenantSlug: SLUG }, body, file }) as any;

describe("createProduct — duplicar", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  /** A foto é o que mais custa refazer: seria outro upload da mesma imagem. */
  it("herda a foto da origem quando nenhum arquivo e enviado", async () => {
    const { categoria, origem } = await cenario();
    const res = mockRes();
    await createProduct(
      req({
        nome: "Duplo Cheddar Bacon",
        id_category: String(categoria.id),
        preco: "55,90",
        duplicarDe: String(origem.id),
      }),
      res,
      () => {}
    );

    expect(res.statusCode).toBe(201);
    expect(res.body.img).toBe("https://cdn.exemplo.com/fotos/cheddar.jpg");
  });

  /** A receita inteira, item a item, e o resto do que custa refazer. */
  it("copia a ficha tecnica com as mesmas quantidades", async () => {
    const { categoria, origem, blend, queijo } = await cenario();
    const res = mockRes();
    await createProduct(
      req({
        nome: "Duplo Cheddar Bacon",
        id_category: String(categoria.id),
        preco: "55,90",
        duplicarDe: String(origem.id),
      }),
      res,
      () => {}
    );

    const ficha = await prismaTest.fichaTecnica.findFirst({
      where: { productId: res.body.id },
      include: { itens: true },
    });
    expect(ficha?.itens).toHaveLength(2);
    const porInsumo = new Map(ficha!.itens.map((i) => [i.insumoId, i.quantidade.toString()]));
    expect(porInsumo.get(blend.id)).toBe("1");
    expect(porInsumo.get(queijo.id)).toBe("40");
  });

  /** A receita da origem nao pode sair do lugar: é uma CÓPIA. */
  it("a ficha da origem continua intacta", async () => {
    const { categoria, origem } = await cenario();
    await createProduct(
      req({
        nome: "Duplo Cheddar Bacon",
        id_category: String(categoria.id),
        preco: "55,90",
        duplicarDe: String(origem.id),
      }),
      mockRes(),
      () => {}
    );

    const daOrigem = await prismaTest.fichaTecnica.findFirst({
      where: { productId: origem.id },
      include: { itens: true },
    });
    expect(daOrigem?.itens).toHaveLength(2);
  });

  /** Quem subiu um arquivo quis trocar a foto, nao herdar a antiga. */
  it("arquivo enviado vence a foto herdada", async () => {
    const { categoria, origem } = await cenario();
    const res = mockRes();
    await createProduct(
      req(
        {
          nome: "Outro",
          id_category: String(categoria.id),
          preco: "10",
          duplicarDe: String(origem.id),
        },
        { key: "fotos/nova.jpg" }
      ),
      res,
      () => {}
    );

    expect(res.statusCode).toBe(201);
    expect(res.body.img).not.toBe("https://cdn.exemplo.com/fotos/cheddar.jpg");
    expect(res.body.img).toContain("nova.jpg");
  });

  /**
   * Sem o filtro por tenant, mandar o id de outra loja copiaria a receita
   * dela — e receita é o que a casa tem de mais próprio.
   */
  it("recusa duplicar produto de outra loja", async () => {
    const { categoria } = await cenario();
    const outro = await prismaTest.tenant.upsert({
      where: { slug: `${SLUG}-outro` },
      update: {},
      create: { slug: `${SLUG}-outro`, nome: "O", main_color: "#000", OnClose: false },
    });
    const catAlheia = await prismaTest.category.create({
      data: { id_tenant: outro.id, nome: "Alheia" },
    });
    const alheio = await prismaTest.product.create({
      data: {
        id_tenant: outro.id,
        id_category: catAlheia.id,
        nome: "Secreto",
        preco: 10,
        img: "https://cdn.exemplo.com/fotos/secreto.jpg",
      },
    });

    const res = mockRes();
    await createProduct(
      req({
        nome: "Roubado",
        id_category: String(categoria.id),
        preco: "10",
        duplicarDe: String(alheio.id),
      }),
      res,
      () => {}
    );

    expect(res.statusCode).toBe(404);
    expect(await prismaTest.product.count({ where: { nome: "Roubado" } })).toBe(0);
  });

  it("origem sem receita gera produto sem ficha, e isso nao e erro", async () => {
    const { tenant, categoria } = await cenario();
    const semFicha = await prismaTest.product.create({
      data: {
        id_tenant: tenant.id,
        id_category: categoria.id,
        nome: "Refrigerante",
        preco: 8,
      },
    });

    const res = mockRes();
    await createProduct(
      req({
        nome: "Refrigerante Zero",
        id_category: String(categoria.id),
        preco: "8",
        duplicarDe: String(semFicha.id),
      }),
      res,
      () => {}
    );

    expect(res.statusCode).toBe(201);
    expect(
      await prismaTest.fichaTecnica.findFirst({ where: { productId: res.body.id } })
    ).toBeNull();
  });

  /** Criar normalmente nao pode ter mudado de comportamento. */
  it("sem duplicarDe segue criando do zero, sem foto e sem ficha", async () => {
    const { categoria } = await cenario();
    const res = mockRes();
    await createProduct(
      req({ nome: "Novo do Zero", id_category: String(categoria.id), preco: "12" }),
      res,
      () => {}
    );

    expect(res.statusCode).toBe(201);
    expect(res.body.img).toBeNull();
    expect(
      await prismaTest.fichaTecnica.findFirst({ where: { productId: res.body.id } })
    ).toBeNull();
  });

  it("recusa duplicarDe que nao e numero", async () => {
    const { categoria } = await cenario();
    const res = mockRes();
    await createProduct(
      req({
        nome: "X",
        id_category: String(categoria.id),
        preco: "10",
        duplicarDe: "abc",
      }),
      res,
      () => {}
    );
    expect(res.statusCode).toBe(400);
  });
});

/**
 * Zero e um preco legitimo — brinde, cortesia, item que so existe para ser
 * escolhido como complemento. O que o sistema impede e o campo VAZIO virar
 * R$ 0,00 no cardapio do cliente sem ninguem ter decidido isso.
 */
describe("createProduct — preco zero", () => {
  beforeEach(async () => {
    await limparEstoque();
  });

  it("cria com preco zero", async () => {
    const { categoria } = await cenario();
    const res = mockRes();
    await createProduct(
      req({ nome: "Brinde", id_category: String(categoria.id), preco: "0" }),
      res,
      () => {}
    );

    expect(res.statusCode).toBe(201);
    expect(res.body.preco).toBe(0);
  });

  it("aceita zero com casas decimais e com virgula", async () => {
    const { categoria } = await cenario();
    for (const preco of ["0.00", "0,00"]) {
      const res = mockRes();
      await createProduct(
        req({ nome: `Brinde ${preco}`, id_category: String(categoria.id), preco }),
        res,
        () => {}
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.preco).toBe(0);
    }
  });

  /** Vazio e "esqueci", nao "e de graca" — e a mensagem diz o caminho. */
  it("recusa preco ausente, dizendo como tornar gratuito", async () => {
    const { categoria } = await cenario();
    const res = mockRes();
    await createProduct(
      req({ nome: "Sem Preco", id_category: String(categoria.id), preco: "" }),
      res,
      () => {}
    );

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("Use 0");
  });

  it("recusa preco negativo", async () => {
    const { categoria } = await cenario();
    const res = mockRes();
    await createProduct(
      req({ nome: "Negativo", id_category: String(categoria.id), preco: "-5" }),
      res,
      () => {}
    );
    expect(res.statusCode).toBe(400);
  });

  it("recusa preco nao numerico", async () => {
    const { categoria } = await cenario();
    const res = mockRes();
    await createProduct(
      req({ nome: "Texto", id_category: String(categoria.id), preco: "abc" }),
      res,
      () => {}
    );
    expect(res.statusCode).toBe(400);
  });
});
