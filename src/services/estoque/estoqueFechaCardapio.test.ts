import { describe, it, expect } from "vitest";
import { filtroDeEstoque, vendavelAgora } from "./estoqueFechaCardapio";

/**
 * A regra que decide se a loja vende ou fica com a vitrine vazia.
 *
 * O caso que deu origem a ela: a migração do Ilma's subiu fichas técnicas sem
 * subir estoque. Todo produto fichado ficou com saldo zero, `disponivel` caiu
 * para false e sobraram 2 artesanais de 10 no ar — com a loja aberta e a carne
 * na chapa.
 */

describe("quando a loja deixa o estoque fechar o cardápio", () => {
  const fecha = true;

  it("produto ativo e com insumo vende", () => {
    expect(vendavelAgora({ ativo: true, disponivel: true }, fecha)).toBe(true);
  });

  it("produto ativo mas sem insumo sai da vitrine: é a proteção que existia", () => {
    expect(vendavelAgora({ ativo: true, disponivel: false }, fecha)).toBe(false);
  });

  it("o filtro vira cláusula de consulta, e não varre o que o banco descartaria", () => {
    expect(filtroDeEstoque(fecha)).toEqual({ disponivel: true });
  });
});

describe("quando a loja NÃO deixa o estoque fechar o cardápio", () => {
  const fecha = false;

  it("sem insumo continua vendendo: o saldo atrasa, a venda não espera", () => {
    expect(vendavelAgora({ ativo: true, disponivel: false }, fecha)).toBe(true);
  });

  it("o filtro some da consulta em vez de virar `disponivel: false`", () => {
    // Negar o filtro traria SÓ o que está sem estoque — o avesso do pedido.
    expect(filtroDeEstoque(fecha)).toEqual({});
  });
});

describe("o interruptor do lojista é soberano nas duas políticas", () => {
  it.each([true, false])(
    "produto desligado no painel nunca vende (estoqueFechaCardapio=%s)",
    (fecha) => {
      expect(vendavelAgora({ ativo: false, disponivel: true }, fecha)).toBe(false);
      expect(vendavelAgora({ ativo: false, disponivel: false }, fecha)).toBe(false);
    }
  );
});
