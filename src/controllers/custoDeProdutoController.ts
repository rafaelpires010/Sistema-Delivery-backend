import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { carregarContextoDeCusto } from "../services/estoque/contextoDeCusto";
import {
  custoUnitarioPorProduto,
  margem,
} from "../services/estoque/custoDeProducao";
import { custoDasLinhas, totalDasLinhas } from "../services/estoque/custoDaFicha";
import { somenteValores } from "../services/estoque/precoDeReferencia";
import type { OrigemDoPreco } from "../services/estoque/precoDeReferencia";

/**
 * Quanto custa hoje cada produto do cardápio, pelos preços cadastrados.
 *
 * NÃO É COLUNA DO BANCO, e não deve virar uma.
 *
 * O custo de um hambúrguer muda sozinho: muda quando chega uma compra de
 * carne mais cara, quando alguém corrige o preço informado de um insumo e
 * quando a receita é editada. Gravado numa coluna de Product, ele começaria
 * certo e envelheceria em silêncio — e o pior momento para descobrir que a
 * margem exibida é de três meses atrás é depois de ter precificado com ela.
 * Derivado, está sempre falando do estoque de agora.
 *
 * O Plano de Produção grava o custo porque é outra coisa: um plano é um
 * RETRATO de uma decisão tomada numa data. Aqui a pergunta é "quanto custa
 * agora", e a resposta tem de mudar quando o mundo muda.
 */

/**
 * Em que o custo se apoia.
 *
 * "COMPRA" é fato: média ponderada do que a loja pagou pelos lotes que ainda
 * estão na prateleira. "INFORMADO" é estimativa: um número que o lojista
 * digitou no cadastro do insumo. "MISTO" é um custo em que os dois entram, e
 * precisa ser dito — uma margem apoiada em parte num palpite não é da mesma
 * natureza de uma apoiada em notas, mesmo que os dois números tenham a mesma
 * quantidade de casas decimais.
 */
export type OrigemDoCusto = OrigemDoPreco | "MISTO";

function origemDoConjunto(
  origens: OrigemDoPreco[]
): OrigemDoCusto | null {
  if (origens.length === 0) return null;
  const temCompra = origens.includes("COMPRA");
  const temInformado = origens.includes("INFORMADO");
  if (temCompra && temInformado) return "MISTO";
  return temCompra ? "COMPRA" : "INFORMADO";
}

export const custoDosProdutos = async (req: Request, res: Response) => {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: req.params.tenantSlug },
      select: { id: true },
    });
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const [produtos, contexto] = await Promise.all([
      prisma.product.findMany({
        where: { id_tenant: tenant.id },
        select: {
          id: true,
          nome: true,
          preco: true,
          ativo: true,
          category: { select: { nome: true } },
        },
      }),
      carregarContextoDeCusto(tenant.id),
    ]);

    const custos = custoUnitarioPorProduto(
      produtos.map((p) => p.id),
      contexto.fichasDeProduto,
      contexto.fichasDeInsumo,
      contexto.ehProduzido,
      somenteValores(contexto.precos)
    );
    const porProduto = new Map(custos.map((c) => [c.productId, c]));

    const linhas = produtos
      .map((produto) => {
        const custo = porProduto.get(produto.id)!;
        // `preco` é Float no banco; passar pela string de 2 casas evita herdar
        // o ruído do binário na conta de margem.
        const precoVenda = new Prisma.Decimal(produto.preco.toFixed(2));

        /**
         * Receita em que NENHUM insumo tem preco: o custo nao e parcial, e
         * desconhecido. A soma daria zero, e "a partir de R$ 0,00" seria o
         * mesmo zero mentiroso que o resto deste sistema existe para nao
         * mostrar. Com um insumo precificado entre tres, o numero ja vale
         * como piso e continua aparecendo.
         */
        const nadaPrecificado =
          custo.insumosUsados.length > 0 &&
          custo.insumosSemPreco.length === custo.insumosUsados.length;

        const custoUnitario = nadaPrecificado ? null : custo.custoUnitario;

        const m = custoUnitario ? margem(custoUnitario, precoVenda) : null;

        const origens = custo.insumosUsados
          .map((id) => contexto.precos.get(id)?.origem)
          .filter((o): o is OrigemDoPreco => o !== undefined);

        return {
          productId: produto.id,
          nome: produto.nome,
          categoria: produto.category?.nome ?? null,
          ativo: produto.ativo,
          precoVenda: precoVenda.toString(),
          custoUnitario: custoUnitario ? custoUnitario.toString() : null,
          semFicha: custo.semFicha,
          /**
           * Com insumo sem preço, o custo é PARCIAL — ou seja, é um PISO, e a
           * margem que sai dele é otimista. Quem exibe precisa saber disso
           * para não anunciar um lucro que ninguém verificou.
           */
          custoIncompleto: custo.insumosSemPreco.length > 0,
          insumosSemPreco: custo.insumosSemPreco.map((id) => ({
            id,
            nome: contexto.insumos.get(id)?.nome ?? `Insumo ${id}`,
          })),
          origem: origemDoConjunto(origens),
          lucroUnitario: m ? m.lucro.toString() : null,
          /**
           * `null` também quando o preço de venda é zero: um item que só
           * existe como opção dentro de outro não tem margem própria, e 0%
           * ou -100% ali seriam respostas inventadas para uma pergunta que
           * não faz sentido.
           */
          margemPercentual: m ? m.percentual.toFixed(1) : null,
        };
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

    return res.status(200).json({ produtos: linhas });
  } catch (e) {
    console.error("[custo] falha ao calcular custo dos produtos:", e);
    return res.status(500).json({
      error: "Falha ao calcular o custo dos produtos.",
      detalhe: (e as Error).message,
    });
  }
};

/**
 * O custo de CADA LINHA da ficha técnica de um produto.
 *
 * Rota separada de `custoDosProdutos` porque a pergunta é outra: aquela
 * responde "quanto custa cada item do cardápio" para a lista inteira, esta
 * abre UM produto. Mandar o detalhamento de todos na primeira engordaria
 * quarenta produtos de payload para a tela que precisa de um.
 *
 * A SOMA DAS LINHAS FECHA COM O TOTAL — as duas saem da mesma explosão (ver
 * `custoDaFicha`). É o que impede a tabela de discordar do resumo que está
 * logo acima dela na mesma tela.
 */
export const custoDaFichaDoProduto = async (req: Request, res: Response) => {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: req.params.tenantSlug },
      select: { id: true },
    });
    if (!tenant) return res.status(404).json({ error: "Loja não encontrada." });

    const productId = Number(req.params.productId);
    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ error: "Produto inválido." });
    }

    // findFirst com o tenant, nunca findUnique por id: a receita de outra
    // loja tem de ser 404, e não o custo do concorrente.
    const produto = await prisma.product.findFirst({
      where: { id: productId, id_tenant: tenant.id },
      select: { id: true },
    });
    if (!produto) {
      return res.status(404).json({ error: "Produto não encontrado." });
    }

    const contexto = await carregarContextoDeCusto(tenant.id);
    const ficha = contexto.fichasDeProduto.get(productId);
    const precos = somenteValores(contexto.precos);

    const linhas = custoDasLinhas(
      ficha?.itens ?? [],
      contexto.fichasDeInsumo,
      contexto.ehProduzido,
      precos
    );
    const { total, incompleto } = totalDasLinhas(linhas);

    return res.status(200).json({
      productId,
      semFicha: !ficha || ficha.itens.length === 0,
      total: total === null ? null : total.toString(),
      totalIncompleto: incompleto,
      itens: linhas.map((linha) => ({
        insumoId: linha.insumoId,
        quantidade: linha.quantidade.toString(),
        custo: linha.custo === null ? null : linha.custo.toString(),
        incompleto: linha.incompleto,
        produzido: linha.produzido,
        /**
         * Em que o custo DESTA linha se apoia. Um ingrediente custeado por
         * preço digitado à mão não é da mesma natureza de um custeado por
         * nota, e quem lê a tabela precisa ver a diferença linha a linha —
         * não só no total.
         */
        origem: origemDoConjunto(
          linha.insumosUsados
            .map((id) => contexto.precos.get(id)?.origem)
            .filter((o): o is OrigemDoPreco => o !== undefined)
        ),
        semPreco: linha.semPreco.map((id) => ({
          id,
          nome: contexto.insumos.get(id)?.nome ?? `Insumo ${id}`,
        })),
      })),
    });
  } catch (e) {
    console.error("[custo] falha ao detalhar a ficha:", e);
    return res.status(500).json({
      error: "Falha ao calcular o custo da ficha.",
      detalhe: (e as Error).message,
    });
  }
};
