import { describe, it, expect } from "vitest";
import { prismaTest } from "../../test/db";
import { carregarPedidoParaNota } from "./pedidoParaNota";
import { textoDaNota } from "./notaDoPedido";

/**
 * A COMANDA LE A QUANTIDADE DA OPCAO.
 *
 * Depois que o checkout passou a aceitar "2x Cremosinho" e a cobrar 2x, o
 * leitor da comanda continuava na juncao legada — que tem so o par (opcao,
 * linha) e nao tem onde guardar "2". O cliente pagava 2 e a cozinha montava 1.
 *
 * Os pedidos sao montados direto no banco, NAO pelo `createOrder`: o que se
 * prende aqui e o LEITOR, e alguns casos (pedido so na juncao legada) o
 * `createOrder` de hoje nao tem como produzir — e so o que o codigo ANTIGO,
 * ainda de pe durante a janela de deploy, gravaria.
 *
 * Todo teste usa mais de uma linha de pedido e/ou quantidade maior que 1:
 * com uma linha e quantidade 1, "contar entradas" e "somar unidades" dao o
 * mesmo numero e um leitor errado passa.
 */

let contador = 0;

async function loja() {
  contador++;
  const tenant = await prismaTest.tenant.create({
    data: {
      slug: `comanda-opcoes-${Date.now()}-${contador}`,
      nome: "T",
      main_color: "#000",
      OnClose: false,
    },
  });
  const cat = await prismaTest.category.create({
    data: { id_tenant: tenant.id, nome: "C" },
  });
  const produto = (nome: string, preco: number, isComplement = false) =>
    prismaTest.product.create({
      data: { id_tenant: tenant.id, id_category: cat.id, nome, preco, isComplement },
    });
  const lanche = await produto("X-Tudo", 20);
  const pizza = await produto("Pizza", 30);
  const cremosinho = await produto("Cremosinho", 2.5, true);
  const cheddar = await produto("Cheddar", 4, true);
  const bacon = await produto("Bacon", 6, true);
  const grupo = await prismaTest.complements.create({
    data: {
      id_tenant: tenant.id,
      nome: "G",
      titulo: "Escolha",
      min_escolha: 0,
      max_escolha: 9,
      max_por_opcao: 9,
    },
  });
  const opcao = (p: { id: number }, precoNoGrupo: number | null = null) =>
    prismaTest.complement.create({
      data: { complementsId: grupo.id, productId: p.id, precoNoGrupo },
    });
  const forma = await prismaTest.formasPagamento.create({
    data: { tenantId: tenant.id, nome: "Pix", tipo: "PIX" },
  });
  return {
    tenant,
    forma,
    lanche,
    pizza,
    opCremosinho: await opcao(cremosinho),
    opCheddar: await opcao(cheddar),
    opBacon: await opcao(bacon),
    opcao,
    cheddar,
  };
}

type LinhaSeed = {
  produto: { id: number; nome: string; preco: number };
  quantidade: number;
  /** O que a juncao LEGADA tem: so os ids, sem quantidade. */
  legado: number[];
  /** O que a tabela NOVA tem. Vazio = o pedido e do codigo antigo. */
  novas: { id_complement: number; quantidade: number; preco_unitario: number }[];
};

async function pedido(
  l: Awaited<ReturnType<typeof loja>>,
  linhas: LinhaSeed[]
): Promise<number> {
  const ordem = await prismaTest.order.create({
    data: {
      id_tenant: l.tenant.id,
      formaPagamentoId: l.forma.id,
      troco: 0,
      shippingPrice: 0,
      preco: 100,
      subtotal: 100,
      status: "pending",
      origem: "DELIVERY",
      tempo_estimado: 30,
      is_retirada: true,
    },
  });
  for (const linha of linhas) {
    const op = await prismaTest.order_Product.create({
      data: {
        id_order: ordem.id,
        id_produto: linha.produto.id,
        nome_produto: linha.produto.nome,
        preco_produto: linha.produto.preco,
        quantidade: linha.quantidade,
        complements: { connect: linha.legado.map((id) => ({ id })) },
      },
    });
    for (const n of linha.novas) {
      await prismaTest.$executeRawUnsafe(
        `INSERT INTO "Order_Product_Complement"
           ("id_order_product", "id_complement", "quantidade", "preco_unitario")
         VALUES ($1, $2, $3, $4)`,
        op.id,
        n.id_complement,
        n.quantidade,
        n.preco_unitario
      );
    }
  }
  return ordem.id;
}

describe("a comanda lê a quantidade da opção", () => {
  it("opção de quantidade 2 imprime '2x', e quantidade 1 imprime só o nome", async () => {
    const l = await loja();
    const id = await pedido(l, [
      {
        produto: l.lanche,
        quantidade: 1,
        legado: [l.opCremosinho.id, l.opCheddar.id],
        novas: [
          { id_complement: l.opCremosinho.id, quantidade: 2, preco_unitario: 2.5 },
          { id_complement: l.opCheddar.id, quantidade: 1, preco_unitario: 4 },
        ],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);
    const texto = textoDaNota(nota!);

    expect(texto).toContain("+ 2x Cremosinho");
    expect(texto).toContain("+ Cheddar");
    expect(texto).not.toContain("1x Cheddar");
  });

  it("duas linhas, cada uma com as suas opções: cada opção na linha certa", async () => {
    const l = await loja();
    const id = await pedido(l, [
      {
        produto: l.lanche,
        quantidade: 1,
        legado: [l.opCremosinho.id, l.opCheddar.id],
        novas: [
          { id_complement: l.opCremosinho.id, quantidade: 2, preco_unitario: 2.5 },
          { id_complement: l.opCheddar.id, quantidade: 1, preco_unitario: 4 },
        ],
      },
      {
        produto: l.pizza,
        quantidade: 1,
        legado: [l.opBacon.id],
        novas: [{ id_complement: l.opBacon.id, quantidade: 3, preco_unitario: 6 }],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);

    const porLinha = nota!.itens.map((i) => ({
      nome: i.nome,
      opcoes: i.opcoes.map((o) => `${o.quantidade}x ${o.nome}`).sort(),
    }));
    expect(porLinha).toEqual([
      { nome: "X-Tudo", opcoes: ["1x Cheddar", "2x Cremosinho"] },
      { nome: "Pizza", opcoes: ["3x Bacon"] },
    ]);
  });

  it("a opção é por unidade do produto: 3 pizzas com 2 bacons cada são 6 bacons", async () => {
    const l = await loja();
    const id = await pedido(l, [
      {
        produto: l.pizza,
        quantidade: 3,
        legado: [l.opBacon.id],
        novas: [{ id_complement: l.opBacon.id, quantidade: 2, preco_unitario: 6 }],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);

    expect(nota!.itens[0].opcoes).toEqual([
      { nome: "Bacon", quantidade: 6, preco: "6.00" },
    ]);
    // A LINHA IMPRESSA, nao so o objeto: 6 bacons a 6,00 sao 36,00. Sem o
    // `* quantidade` na hora de imprimir, a linha sairia com 6,00.
    const linha = textoDaNota(nota!).split("\n").find((l) => l.includes("+ 6x Bacon"));
    expect(linha).toMatch(/^ {2}\+ 6x Bacon\s+R\$ 36,00$/);
  });

  it("pedido só na junção legada (código antigo, janela de deploy) imprime as opções, 1 por unidade", async () => {
    const l = await loja();
    const id = await pedido(l, [
      {
        produto: l.lanche,
        quantidade: 2,
        legado: [l.opCremosinho.id, l.opCheddar.id],
        novas: [],
      },
      {
        produto: l.pizza,
        quantidade: 1,
        legado: [l.opBacon.id],
        novas: [],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);

    // A juncao legada nao tem quantidade: vale 1 POR UNIDADE. Na linha de 2
    // lanches isso sao 2 de cada; na de 1 pizza, 1 bacon.
    expect(
      nota!.itens.map((i) => i.opcoes.map((o) => `${o.quantidade}x ${o.nome}`).sort())
    ).toEqual([["2x Cheddar", "2x Cremosinho"], ["1x Bacon"]]);
    expect(textoDaNota(nota!)).toContain("+ Bacon");
  });

  it("a queda para a legada vale por linha: uma linha nova e outra só legada", async () => {
    const l = await loja();
    const id = await pedido(l, [
      {
        produto: l.lanche,
        quantidade: 1,
        legado: [l.opCremosinho.id],
        novas: [{ id_complement: l.opCremosinho.id, quantidade: 2, preco_unitario: 2.5 }],
      },
      {
        produto: l.pizza,
        quantidade: 1,
        legado: [l.opBacon.id],
        novas: [],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);

    expect(nota!.itens.map((i) => i.opcoes.map((o) => `${o.quantidade}x ${o.nome}`))).toEqual([
      ["2x Cremosinho"],
      ["1x Bacon"],
    ]);
  });

  it("pedido sem nenhuma opção não imprime opção e não quebra", async () => {
    const l = await loja();
    const id = await pedido(l, [
      { produto: l.lanche, quantidade: 2, legado: [], novas: [] },
      {
        produto: l.pizza,
        quantidade: 1,
        legado: [l.opBacon.id],
        novas: [{ id_complement: l.opBacon.id, quantidade: 2, preco_unitario: 6 }],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);

    expect(nota!.itens[0].opcoes).toEqual([]);
    expect(nota!.itens[1].opcoes).toHaveLength(1);
    expect(textoDaNota(nota!)).not.toContain("+ undefined");
  });

  it("o preço impresso é o congelado em preco_unitario, não o de hoje", async () => {
    const l = await loja();
    // Hoje o Cheddar custa 4 (produto) e 7 no grupo. O cliente pagou 1,50.
    const op = await l.opcao(l.cheddar, 7);
    const id = await pedido(l, [
      {
        produto: l.lanche,
        quantidade: 1,
        legado: [op.id],
        novas: [{ id_complement: op.id, quantidade: 2, preco_unitario: 1.5 }],
      },
      {
        produto: l.pizza,
        quantidade: 1,
        legado: [l.opBacon.id],
        novas: [{ id_complement: l.opBacon.id, quantidade: 1, preco_unitario: 0 }],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);

    expect(nota!.itens[0].opcoes[0]).toEqual({ nome: "Cheddar", quantidade: 2, preco: "1.50" });
    // Zero congelado ("ja paga no combo") sobrevive; Bacon custa 6 hoje.
    expect(nota!.itens[1].opcoes[0]).toEqual({ nome: "Bacon", quantidade: 1, preco: "0.00" });
  });

  it("legada: o zero do combo sobrevive ao fallback (Coca de 8,00 com precoNoGrupo 0 imprime 0,00)", async () => {
    const l = await loja();
    const coca = await prismaTest.product.create({
      data: {
        id_tenant: l.tenant.id,
        id_category: (await prismaTest.category.findFirstOrThrow({ where: { id_tenant: l.tenant.id } })).id,
        nome: "Coca",
        preco: 8,
        isComplement: true,
      },
    });
    const opCoca = await l.opcao(coca, 0);
    // Uma segunda opcao legada herdando o preco do produto, para o `??` nao
    // ser lido como "sempre o preco do produto" nem como "sempre zero".
    const id = await pedido(l, [
      {
        produto: l.lanche,
        quantidade: 1,
        legado: [opCoca.id, l.opCheddar.id],
        novas: [],
      },
    ]);

    const nota = await carregarPedidoParaNota(l.tenant.id, id);

    const porNome = Object.fromEntries(nota!.itens[0].opcoes.map((o) => [o.nome, o.preco]));
    expect(porNome).toEqual({ Coca: "0.00", Cheddar: "4.00" });
    expect(textoDaNota(nota!)).toMatch(/\+ Coca\s+R\$ 0,00/);
  });
});
