import { describe, it, expect } from "vitest";
import { validarEscolhas, type GrupoParaValidar } from "./validarEscolhas";

function grupo(p: Partial<GrupoParaValidar> = {}): GrupoParaValidar {
  return {
    id: 1,
    nome: "Bebida",
    titulo: null,
    min_escolha: null,
    max_escolha: null,
    max_por_opcao: null,
    items: [
      { id: 10, ativo: true },
      { id: 11, ativo: true },
      { id: 12, ativo: true },
    ],
    ...p,
  };
}

const um = (id: number, quantidade = 1) => ({ id, quantidade });

describe("validarEscolhas", () => {
  describe("o caso do lojista: unidades somadas", () => {
    const g = () => grupo({ min_escolha: 2, max_escolha: 2, max_por_opcao: 2 });

    it("sem violacao quando tudo esta dentro das regras", () => {
      expect(validarEscolhas([g()], [um(10), um(11)])).toEqual([]);
    });
    it("soma unidades: 2 de uma opcao satisfazem minimo 2", () => {
      expect(validarEscolhas([g()], [um(10, 2)])).toEqual([]);
    });
    it("soma unidades: 2+2 em duas opcoes violam maximo 2", () => {
      const v = validarEscolhas([g()], [um(10, 2), um(11, 2)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("no máximo 2 unidades");
    });
    it("3 unidades no total violam maximo 2 mesmo com opcoes distintas", () => {
      const v = validarEscolhas([g()], [um(10), um(11), um(12)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("no máximo 2 unidades");
    });
    it("1 unidade viola minimo 2", () => {
      const v = validarEscolhas([g()], [um(10)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("no mínimo 2 unidades");
    });
  });

  describe("minimo e zero escolhas", () => {
    it("zero escolhas passa em grupo com min 0", () => {
      expect(validarEscolhas([grupo({ min_escolha: 0, max_escolha: 3 })], [])).toEqual([]);
    });
    it("zero escolhas viola grupo com minimo 1", () => {
      const v = validarEscolhas([grupo({ min_escolha: 1 })], []);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("no mínimo 1 unidade;");
    });
    it("exatamente o minimo passa", () => {
      expect(validarEscolhas([grupo({ min_escolha: 2 })], [um(10), um(11)])).toEqual([]);
    });
    it("exatamente o maximo passa", () => {
      expect(validarEscolhas([grupo({ max_escolha: 2 })], [um(10), um(11)])).toEqual([]);
    });
    it("um acima do maximo viola", () => {
      expect(
        validarEscolhas([grupo({ max_escolha: 2 })], [um(10), um(11), um(12)])
      ).toHaveLength(1);
    });
  });

  describe("limites nulos", () => {
    it("grupo sem min nem max nao gera violacao", () => {
      expect(validarEscolhas([grupo()], [])).toEqual([]);
      expect(validarEscolhas([grupo()], [um(10), um(11), um(12)])).toEqual([]);
    });
    it("max_escolha nulo = sem teto no total", () => {
      expect(
        validarEscolhas([grupo({ max_por_opcao: 50 })], [um(10, 20), um(11, 20)])
      ).toEqual([]);
    });
    it("min_escolha nulo = nada obrigatorio", () => {
      expect(validarEscolhas([grupo({ min_escolha: null, max_escolha: 2 })], [])).toEqual([]);
    });
    it("max_escolha 0 explicito vale zero, nao sem teto", () => {
      expect(validarEscolhas([grupo({ max_escolha: 0 })], [um(10)])).toHaveLength(1);
    });
  });

  describe("max_por_opcao", () => {
    it("max_por_opcao nulo trata como sem repeticao", () => {
      const v = validarEscolhas([grupo({ max_por_opcao: null })], [um(10, 2)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("não permite repetir");
    });
    it("max_por_opcao 1 recusa duas unidades da mesma opcao", () => {
      const v = validarEscolhas([grupo({ max_por_opcao: 1 })], [um(10, 2)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("não permite repetir");
    });
    it("opcoes diferentes nao contam como repeticao com max_por_opcao 1", () => {
      expect(validarEscolhas([grupo({ max_por_opcao: 1 })], [um(10), um(11)])).toEqual([]);
    });
    it("max_por_opcao 2 aceita 2 da mesma e recusa 3", () => {
      const g = () => grupo({ max_por_opcao: 2 });
      expect(validarEscolhas([g()], [um(10, 2)])).toEqual([]);
      const v = validarEscolhas([g()], [um(10, 3)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("no máximo 2 unidades da mesma opção");
    });
    it("o limite por opcao vale por opcao, nao pelo grupo", () => {
      expect(validarEscolhas([grupo({ max_por_opcao: 2 })], [um(10, 2), um(11, 2)])).toEqual([]);
    });
  });

  describe("entradas ruins", () => {
    it("opcao que nao pertence a nenhum grupo do produto vira violacao", () => {
      const v = validarEscolhas([grupo()], [um(999)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("999");
    });
    it("opcao de outro grupo nao conta para o grupo errado", () => {
      const a = grupo({ id: 1, nome: "A", max_escolha: 1, items: [{ id: 1, ativo: true }] });
      const b = grupo({ id: 2, nome: "B", max_escolha: 1, items: [{ id: 2, ativo: true }] });
      expect(validarEscolhas([a, b], [um(1), um(2)])).toEqual([]);
    });
    it("opcao listada em dois grupos conta so no primeiro", () => {
      const a = grupo({ id: 1, nome: "A", max_escolha: 1, items: [{ id: 10, ativo: true }] });
      const b = grupo({
        id: 2,
        nome: "B",
        max_escolha: 0,
        items: [{ id: 10, ativo: true }, { id: 20, ativo: true }],
      });
      expect(validarEscolhas([a, b], [um(10)])).toEqual([]);
    });
    it("opcao inativa vira violacao", () => {
      const g = grupo({ items: [{ id: 10, ativo: false }, { id: 11, ativo: true }] });
      const v = validarEscolhas([g], [um(10)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("não está disponível");
    });
    it("opcao inativa nao entra na soma do maximo", () => {
      const g = grupo({
        max_escolha: 1,
        items: [{ id: 10, ativo: false }, { id: 11, ativo: true }],
      });
      const v = validarEscolhas([g], [um(10), um(11)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("não está disponível");
    });
    it("quantidade zero vira violacao", () => {
      const v = validarEscolhas([grupo()], [um(10, 0)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("Quantidade inválida");
    });
    it("quantidade negativa vira violacao e nao abate o total", () => {
      const g = grupo({ min_escolha: 1, max_escolha: 1, max_por_opcao: 5 });
      const v = validarEscolhas([g], [um(10, -1), um(11, 2)]);
      expect(v.some((x) => x.mensagem.includes("Quantidade inválida"))).toBe(true);
      expect(v.some((x) => x.mensagem.includes("no máximo"))).toBe(true);
    });
    it("quantidade fracionada ou NaN vira violacao", () => {
      expect(validarEscolhas([grupo()], [um(10, 1.5)])).toHaveLength(1);
      expect(validarEscolhas([grupo()], [um(10, NaN)])).toHaveLength(1);
    });
    it("entradas duplicadas do mesmo id sao somadas contra max_por_opcao", () => {
      const v = validarEscolhas([grupo({ max_por_opcao: 2 })], [um(10, 2), um(10, 1)]);
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("da mesma opção");
    });
    it("entradas duplicadas do mesmo id sao somadas contra max_escolha", () => {
      const v = validarEscolhas(
        [grupo({ max_escolha: 2, max_por_opcao: 5 })],
        [um(10, 1), um(10, 1), um(10, 1)]
      );
      expect(v).toHaveLength(1);
      expect(v[0].mensagem).toContain("escolheu 3");
    });
    it("entradas duplicadas somam para o minimo", () => {
      expect(
        validarEscolhas([grupo({ min_escolha: 2, max_por_opcao: 2 })], [um(10), um(10)])
      ).toEqual([]);
    });
    it("a mesma entrada invalida repetida avisa uma vez so", () => {
      expect(validarEscolhas([grupo()], [um(999), um(999)])).toHaveLength(1);
    });
  });

  describe("mensagens", () => {
    it("a mensagem nomeia o grupo pelo titulo quando ha titulo", () => {
      const v = validarEscolhas(
        [grupo({ nome: "Interno", titulo: "Escolha sua bebida", min_escolha: 1 })],
        []
      );
      expect(v[0].grupo).toBe("Escolha sua bebida");
      expect(v[0].mensagem).toContain("Escolha sua bebida");
      expect(v[0].mensagem).not.toContain("Interno");
    });
    it("a mensagem cai no nome quando titulo e nulo", () => {
      const v = validarEscolhas([grupo({ nome: "Bebida", titulo: null, min_escolha: 1 })], []);
      expect(v[0].grupo).toBe("Bebida");
      expect(v[0].mensagem).toContain("Bebida");
    });
    it("acumula violacoes de grupos diferentes", () => {
      const a = grupo({ id: 1, nome: "A", min_escolha: 1, items: [{ id: 1, ativo: true }] });
      const b = grupo({ id: 2, nome: "B", min_escolha: 1, items: [{ id: 2, ativo: true }] });
      const v = validarEscolhas([a, b], []);
      expect(v.map((x) => x.grupo)).toEqual(["A", "B"]);
    });
    it("acumula violacoes diferentes no mesmo grupo", () => {
      const g = grupo({ max_escolha: 1, max_por_opcao: 1 });
      expect(validarEscolhas([g], [um(10, 2)])).toHaveLength(2);
    });
  });
});
