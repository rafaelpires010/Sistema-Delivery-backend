import { describe, it, expect } from "vitest";
import {
  montarPayloadItem,
  type EntradaItem,
  type GrupoLocal,
  type OpcaoLocal,
} from "./montarPayloadItem";
import { idIfood } from "./idIfood";

const MERCHANT = "c92287da-1eef-4629-89c7-ad954cad2ced";
const CATEGORIA = "9328d8db-affb-4922-a330-97bbb85c1691";

function entrada(over: Partial<EntradaItem> = {}): EntradaItem {
  return {
    produto: {
      id: 42,
      nome: "X-Salada",
      descricao: "Pao, hamburguer, alface e tomate",
      preco: 29.9,
      ativo: true,
      img: null,
    },
    categoriaIfoodId: CATEGORIA,
    index: 0,
    grupos: [],
    ...over,
  };
}

function opcao(over: Partial<OpcaoLocal> = {}): OpcaoLocal {
  return {
    id: 7,
    ativo: true,
    produto: { id: 500, nome: "Bacon", preco: 4.5, ativo: true },
    ...over,
  };
}

function grupo(over: Partial<GrupoLocal> = {}): GrupoLocal {
  return {
    id: 3,
    nome: "Adicionais",
    ativo: true,
    min_escolha: null,
    max_escolha: null,
    items: [opcao()],
    ...over,
  };
}

describe("montarPayloadItem", () => {
  it("deriva o id do item e o productId a partir do id local", () => {
    // A API exige UUID no item e no product, e recusa payload sem eles. Sao
    // derivados para que uma sincronizacao interrompida antes do write-back
    // produza os mesmos ids na proxima vez, atualizando em vez de duplicar.
    const p = montarPayloadItem(MERCHANT, entrada());

    expect(p.item.id).toBe(idIfood(MERCHANT, "item", 42));
    expect(p.item.productId).toBe(idIfood(MERCHANT, "product", 42));
  });

  it("o item carrega categoria, externalCode, index, status e preco", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ index: 3, produto: { ...entrada().produto, preco: 30.299999999999997 } })
    );

    expect(p.item.categoryId).toBe(CATEGORIA);
    expect(p.item.externalCode).toBe("42");
    expect(p.item.index).toBe(3);
    expect(p.item.status).toBe("AVAILABLE");
    expect(p.item.price.value).toBe(30.3);
  });

  it("produto inativo vai como UNAVAILABLE", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ produto: { ...entrada().produto, ativo: false } })
    );

    expect(p.item.status).toBe("UNAVAILABLE");
  });

  it("nome e descricao ficam no product, nao no item", () => {
    // Correcao vinda da API real: o item nao tem name nem description. Quem
    // carrega os dois e a entrada correspondente em products[].
    const p = montarPayloadItem(MERCHANT, entrada());

    expect(p.products[0].name).toBe("X-Salada");
    expect(p.products[0].description).toBe("Pao, hamburguer, alface e tomate");
    expect(p.item).not.toHaveProperty("name");
  });

  it("o product reusa exatamente o UUID referenciado em item.productId", () => {
    // Se os dois divergirem o iFood recusa o payload: o item aponta para um
    // produto que nao esta na lista.
    const p = montarPayloadItem(MERCHANT, entrada());

    expect(p.products[0].id).toBe(p.item.productId);
    expect(p.products[0].externalCode).toBe("42");
  });

  it("o grupo entra em optionGroups com id derivado, nome e externalCode", () => {
    const p = montarPayloadItem(MERCHANT, entrada({ grupos: [grupo()] }));

    expect(p.optionGroups[0].id).toBe(idIfood(MERCHANT, "optionGroup", 3));
    expect(p.optionGroups[0].name).toBe("Adicionais");
    expect(p.optionGroups[0].externalCode).toBe("3");
  });

  it("optionIds lista os UUIDs das opcoes do grupo", () => {
    // Sem isso a API recusa: "Options provided in payload but no optionGroups
    // have optionIds".
    const p = montarPayloadItem(MERCHANT, entrada({ grupos: [grupo()] }));

    expect(p.optionGroups[0].optionIds).toEqual([idIfood(MERCHANT, "option", 7)]);
  });

  it("a opcao entra em options apontando para o grupo e para seu produto", () => {
    const p = montarPayloadItem(MERCHANT, entrada({ grupos: [grupo()] }));

    expect(p.options[0].id).toBe(idIfood(MERCHANT, "option", 7));
    expect(p.options[0].optionGroupId).toBe(idIfood(MERCHANT, "optionGroup", 3));
    expect(p.options[0].productId).toBe(idIfood(MERCHANT, "product", 500));
    expect(p.options[0].externalCode).toBe("7");
    expect(p.options[0].price.value).toBe(4.5);
  });

  it("o produto da opcao entra em products com externalCode proprio", () => {
    // O nome da opcao mora no produto dela, nao na opcao — mesma correcao que
    // vale para o item. E o externalCode do produto e o do Product local (500),
    // enquanto o da opcao e o do Complement (7): sao de-paras diferentes.
    const p = montarPayloadItem(MERCHANT, entrada({ grupos: [grupo()] }));
    const prodOpcao = p.products.find((x) => x.name === "Bacon");

    expect(prodOpcao).toBeDefined();
    expect(prodOpcao!.id).toBe(idIfood(MERCHANT, "product", 500));
    expect(prodOpcao!.externalCode).toBe("500");
  });

  it("o produto principal referencia o grupo com min, max e index", () => {
    // min/max nao ficam no grupo: ficam na RELACAO produto-grupo. O mesmo
    // grupo pode ser reusado por produtos diferentes com limites diferentes.
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ grupos: [grupo({ min_escolha: 1, max_escolha: 2 })] })
    );

    expect(p.products[0].optionGroups).toEqual([
      { id: idIfood(MERCHANT, "optionGroup", 3), min: 1, max: 2, index: 0 },
    ]);
  });

  it("min_escolha nulo vira 0: o grupo nao e obrigatorio", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ grupos: [grupo({ min_escolha: null })] })
    );

    expect(p.products[0].optionGroups![0].min).toBe(0);
  });

  it("max_escolha nulo vira a quantidade de opcoes selecionaveis", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({
        grupos: [
          grupo({
            max_escolha: null,
            items: [
              opcao({ id: 1 }),
              opcao({ id: 2 }),
              opcao({ id: 3, ativo: false }),
            ],
          }),
        ],
      })
    );

    expect(p.products[0].optionGroups![0].max).toBe(2);
  });

  it("max nunca e menor que 1", () => {
    // Regra da API, verificada: "max must not be less than 1". Um grupo sem
    // nenhuma opcao selecionavel calcularia 0 e derrubaria o PUT do item
    // inteiro — nao so daquele grupo.
    const p = montarPayloadItem(
      MERCHANT,
      entrada({
        grupos: [grupo({ max_escolha: null, items: [opcao({ ativo: false })] })],
      })
    );

    expect(p.products[0].optionGroups![0].max).toBe(1);
  });

  it("opcao inativa vai como UNAVAILABLE", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ grupos: [grupo({ items: [opcao({ ativo: false })] })] })
    );

    expect(p.options[0].status).toBe("UNAVAILABLE");
  });

  it("opcao cujo PRODUTO esta inativo vai como UNAVAILABLE", () => {
    // Complement e Product sao registros distintos: o lojista desativa o
    // produto "Bacon" no cardapio e o Complement continua ativo.
    const p = montarPayloadItem(
      MERCHANT,
      entrada({
        grupos: [
          grupo({
            items: [
              opcao({
                ativo: true,
                produto: { id: 500, nome: "Bacon", preco: 4.5, ativo: false },
              }),
            ],
          }),
        ],
      })
    );

    expect(p.options[0].status).toBe("UNAVAILABLE");
  });

  it("arredonda o preco da opcao para duas casas", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({
        grupos: [
          grupo({
            items: [
              opcao({
                produto: { id: 500, nome: "Bacon", preco: 4.300000000000001, ativo: true },
              }),
            ],
          }),
        ],
      })
    );

    expect(p.options[0].price.value).toBe(4.3);
  });

  it("max nulo nao conta opcao cujo produto esta inativo", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({
        grupos: [
          grupo({
            max_escolha: null,
            items: [
              opcao({ id: 1 }),
              opcao({ id: 2, produto: { id: 501, nome: "Cheddar", preco: 3, ativo: false } }),
            ],
          }),
        ],
      })
    );

    expect(p.products[0].optionGroups![0].max).toBe(1);
  });

  it("grupo inativo vai como UNAVAILABLE", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ grupos: [grupo({ ativo: false })] })
    );

    expect(p.optionGroups[0].status).toBe("UNAVAILABLE");
  });

  it("grupo sem nenhuma opcao selecionavel vai como UNAVAILABLE", () => {
    // Grupo vazio na tela do iFood e um passo morto na compra. Nao da para
    // omitir do payload: se ele ja existe la, sumir nao o desativa — so deixa
    // de atualiza-lo.
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ grupos: [grupo({ ativo: true, items: [opcao({ ativo: false })] })] })
    );

    expect(p.optionGroups[0].status).toBe("UNAVAILABLE");
  });

  it("leva o imagePath do iFood no produto quando a foto ja subiu", () => {
    const p = montarPayloadItem(
      MERCHANT,
      entrada({ imagePath: "c92287da/202609221226_abc.png" })
    );

    expect(p.products[0].imagePath).toBe("c92287da/202609221226_abc.png");
  });

  it("omite imagePath quando a foto ainda nao subiu", () => {
    // Mandar string vazia ou null apagaria a foto que ja esta na loja. Ausente
    // e o unico valor que significa "nao mexa nisso".
    const p = montarPayloadItem(MERCHANT, entrada({ imagePath: undefined }));

    expect(p.products[0]).not.toHaveProperty("imagePath");
  });
});
