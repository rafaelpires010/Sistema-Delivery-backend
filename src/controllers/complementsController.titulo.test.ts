import { describe, it, expect, beforeEach } from "vitest";
import { prismaTest } from "../test/db";
import {
  createComplementsGroup,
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
  return res;
}

const SLUG = "test-titulo-compl";

async function tenant() {
  const t = await prismaTest.tenant.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, nome: "T", main_color: "#000", OnClose: false },
  });
  await prismaTest.complements.deleteMany({ where: { id_tenant: t.id } });
  return t;
}

const req = (body: any, id?: number) =>
  ({
    params: { tenantSlug: SLUG, ...(id ? { groupId: String(id) } : {}) },
    body,
  }) as any;

describe("titulo do grupo de complementos", () => {
  beforeEach(async () => {
    await tenant();
  });

  /** O caso que motivou o campo: "Refrigerante lata" vs "Selecione o refrigerante". */
  it("grava nome e titulo separados", async () => {
    const res = mockRes();
    await createComplementsGroup(
      req({ nome: "Refrigerante lata", titulo: "Selecione o refrigerante" }),
      res
    );

    expect(res.statusCode).toBe(201);
    expect(res.body.nome).toBe("Refrigerante lata");
    expect(res.body.titulo).toBe("Selecione o refrigerante");
  });

  /**
   * `null` = "nao personalizado, use o nome". Copiar o nome na criacao
   * congelaria o texto do cliente no nome antigo assim que alguem renomeasse.
   */
  it("sem titulo fica null, e nao uma copia do nome", async () => {
    const res = mockRes();
    await createComplementsGroup(req({ nome: "Escolha seu Molho" }), res);
    expect(res.statusCode).toBe(201);
    expect(res.body.titulo).toBeNull();
  });

  /** String vazia poria um cabecalho em branco no cardapio. */
  it("titulo em branco vira null", async () => {
    const res = mockRes();
    await createComplementsGroup(req({ nome: "Molhos", titulo: "   " }), res);
    expect(res.body.titulo).toBeNull();
  });

  it("apara espacos das pontas", async () => {
    const res = mockRes();
    await createComplementsGroup(
      req({ nome: "Molhos", titulo: "  Escolha o molho  " }),
      res
    );
    expect(res.body.titulo).toBe("Escolha o molho");
  });

  it("atualiza o titulo sem tocar no nome", async () => {
    const t = await tenant();
    const grupo = await prismaTest.complements.create({
      data: { id_tenant: t.id, nome: "Refrigerante lata" },
    });

    const res = mockRes();
    await updateComplementsGroup(
      req({ titulo: "Selecione o refrigerante" }, grupo.id),
      res
    );

    const depois = await prismaTest.complements.findUnique({
      where: { id: grupo.id },
    });
    expect(depois?.nome).toBe("Refrigerante lata");
    expect(depois?.titulo).toBe("Selecione o refrigerante");
  });

  /** Limpar o titulo e como se volta a valer o nome. */
  it("titulo vazio no update limpa e devolve o fallback", async () => {
    const t = await tenant();
    const grupo = await prismaTest.complements.create({
      data: { id_tenant: t.id, nome: "Molhos", titulo: "Escolha o molho" },
    });

    await updateComplementsGroup(req({ titulo: "" }, grupo.id), mockRes());

    const depois = await prismaTest.complements.findUnique({
      where: { id: grupo.id },
    });
    expect(depois?.titulo).toBeNull();
  });

  /** Ausente nao mexe: salvar so o nome nao pode apagar o titulo. */
  it("update sem o campo preserva o titulo gravado", async () => {
    const t = await tenant();
    const grupo = await prismaTest.complements.create({
      data: { id_tenant: t.id, nome: "Molhos", titulo: "Escolha o molho" },
    });

    await updateComplementsGroup(req({ nome: "Molhos da Casa" }, grupo.id), mockRes());

    const depois = await prismaTest.complements.findUnique({
      where: { id: grupo.id },
    });
    expect(depois?.nome).toBe("Molhos da Casa");
    expect(depois?.titulo).toBe("Escolha o molho");
  });

  /**
   * Repeticao conta a MESMA opcao, e nao opcoes distintas: "ate 3
   * refrigerantes" com repeticao permite 3x Coca; sem, exige tres sabores.
   */
  describe("limite por opcao", () => {
    it("grava o limite de repeticao", async () => {
      const res = mockRes();
      await createComplementsGroup(
        req({ nome: "Bebidas do combo", max_escolha: "3", max_por_opcao: "2" }),
        res
      );
      expect(res.statusCode).toBe(201);
      expect(res.body.max_escolha).toBe(3);
      expect(res.body.max_por_opcao).toBe(2);
    });

    /** `null` e 1 dizem a mesma coisa; guardar null nao inventa uma regra. */
    it("ausente, vazio e 1 viram null", async () => {
      for (const valor of [undefined, "", "1", 1]) {
        const res = mockRes();
        await createComplementsGroup(
          req({ nome: `G${String(valor)}`, max_por_opcao: valor }),
          res
        );
        expect(res.body.max_por_opcao).toBeNull();
      }
    });

    /** Limite que nao se entende nao pode virar limite inventado. */
    it("valor invalido ou negativo vira null", async () => {
      for (const valor of ["abc", "-3", "0"]) {
        const res = mockRes();
        await createComplementsGroup(
          req({ nome: `X${valor}`, max_por_opcao: valor }),
          res
        );
        expect(res.body.max_por_opcao).toBeNull();
      }
    });

    it("update limpa o limite quando vem vazio", async () => {
      const t = await tenant();
      const grupo = await prismaTest.complements.create({
        data: { id_tenant: t.id, nome: "Combo", max_por_opcao: 3 },
      });

      await updateComplementsGroup(req({ max_por_opcao: "" }, grupo.id), mockRes());

      const depois = await prismaTest.complements.findUnique({
        where: { id: grupo.id },
      });
      expect(depois?.max_por_opcao).toBeNull();
    });

    /** Ausente nao mexe: salvar so o nome nao pode apagar a regra. */
    it("update sem o campo preserva o limite", async () => {
      const t = await tenant();
      const grupo = await prismaTest.complements.create({
        data: { id_tenant: t.id, nome: "Combo", max_por_opcao: 3 },
      });

      await updateComplementsGroup(req({ nome: "Combo Grande" }, grupo.id), mockRes());

      const depois = await prismaTest.complements.findUnique({
        where: { id: grupo.id },
      });
      expect(depois?.max_por_opcao).toBe(3);
    });
  });
});
