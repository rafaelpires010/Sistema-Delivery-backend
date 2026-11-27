import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
import { consumoDoCarrinho, explodirFicha } from "../services/estoque/explodirFicha";
import { carregarFichas } from "../services/estoque/carregarFichas";
import { somaDasOpcoes } from "../services/cardapio/precoDaOpcao";
import {
  conferirRecebido,
  lerVenda,
  ORIGEM_BALCAO,
  STATUS_BALCAO,
  totalDaVenda,
  trocoDe,
} from "../services/balcao/vendaDeBalcao";
import { dataDoDia, diaDoCaixa, ehDiaValido, hoje } from "../services/financeiro/periodo";
import { imprimirPedidoDaLoja } from "./impressoraController";

/**
 * Venda de balcao: o cliente esta na frente, paga e leva.
 *
 * NASCE CONCLUIDA E FORA DA ESTEIRA. Nao passa por "recebido" nem emite o
 * evento de pedido novo para a cozinha — a esteira de delivery existe para o
 * tempo entre o pedido e a entrega, e aqui esse tempo nao existe. O que o
 * balcao compartilha com o delivery e tudo que vem DEPOIS: baixa de estoque,
 * faturamento, custo, relatorio de produtos.
 *
 * O PRECO E RELIDO DO BANCO, SEMPRE. O tablet manda ids e quantidades; quanto
 * custa cada coisa quem decide e o servidor. Aceitar o total que a tela
 * calculou seria deixar o preco de venda depender de um aparelho que fica no
 * balcao o dia inteiro.
 */

const ZERO = new Prisma.Decimal(0);

async function tenantPorSlug(slug: string) {
  return prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
}

export const registrarVenda = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) {
      return res.status(404).json({ error: "Estabelecimento não encontrado." });
    }

    const leitura = lerVenda(req.body);
    if (!leitura.ok) return res.status(400).json({ error: leitura.erro });
    const { venda } = leitura;

    const forma = await prisma.formasPagamento.findFirst({
      where: { id: venda.formaPagamentoId, tenantId: tenant.id, ativo: true },
      select: { id: true, nome: true, aceitaTroco: true },
    });
    if (!forma) {
      return res
        .status(400)
        .json({ error: "Forma de pagamento inválida ou inativa." });
    }

    /**
     * Produtos e opcoes buscados POR TENANT. Um id de outra loja no corpo
     * venderia o produto dela e baixaria o estoque dela — 400 e nao 403,
     * porque e dado invalido no corpo e nao falta de acesso de quem chamou.
     */
    const idsDeProduto = [...new Set(venda.itens.map((i) => i.productId))];
    const produtos = await prisma.product.findMany({
      where: { id: { in: idsDeProduto }, id_tenant: tenant.id },
      select: { id: true, nome: true, preco: true, ativo: true },
    });
    const porId = new Map(produtos.map((p) => [p.id, p]));
    if (idsDeProduto.some((id) => !porId.has(id))) {
      return res.status(400).json({
        error: "Há produto que não existe neste estabelecimento na venda.",
      });
    }
    const inativo = produtos.find((p) => !p.ativo);
    if (inativo) {
      return res
        .status(400)
        .json({ error: `"${inativo.nome}" está desativado e não pode ser vendido.` });
    }

    const idsDeOpcao = [
      ...new Set(venda.itens.flatMap((i) => i.complementIds)),
    ];
    const opcoes = idsDeOpcao.length
      ? await prisma.complement.findMany({
          where: { id: { in: idsDeOpcao }, product: { id_tenant: tenant.id } },
          include: { product: true },
        })
      : [];
    if (opcoes.length !== idsDeOpcao.length) {
      return res
        .status(400)
        .json({ error: "Há opção que não existe neste estabelecimento na venda." });
    }
    const opcaoPorId = new Map(opcoes.map((o) => [o.id, o]));

    /**
     * O preco de cada linha: o do produto mais as opcoes, pela MESMA funcao
     * que o pedido de delivery usa. Duas contas para o mesmo preco acabariam
     * divergindo, e o balcao cobraria diferente da vitrine pelo mesmo lanche.
     */
    const linhas = venda.itens.map((item) => {
      const produto = porId.get(item.productId)!;
      const escolhidas = item.complementIds.map((id) => opcaoPorId.get(id)!);
      const precoUnitario = new Prisma.Decimal(produto.preco.toFixed(2)).add(
        new Prisma.Decimal(somaDasOpcoes(escolhidas).toFixed(2))
      );
      return { item, produto, precoUnitario };
    });

    const total = totalDaVenda(
      linhas.map((l) => ({
        precoUnitario: l.precoUnitario,
        quantidade: l.item.quantidade,
      }))
    );

    const conferencia = conferirRecebido(venda.recebido, total);
    if (!conferencia.ok) {
      return res.status(400).json({ error: conferencia.erro });
    }
    const troco = trocoDe(venda.recebido, total);

    // LEITURAS fora da transacao, como no pedido de delivery: segurar a
    // transacao aberta durante I/O e o que a faz estourar timeout sob carga.
    const itensConsumo = consumoDoCarrinho(
      venda.itens.map((i) => ({
        product: {
          id: i.productId,
          selectedComplements: i.complementIds.map((id) => ({
            product: { id: opcaoPorId.get(id)!.product.id },
          })),
        },
        qt: i.quantidade,
      }))
    );
    const fichas = await carregarFichas(
      tenant.id,
      itensConsumo.map((i) => i.productId)
    );
    const consumo = explodirFicha(itensConsumo, fichas);

    const criada = await prisma.$transaction(
      async (tx) => {
        const ordem = await tx.order.create({
          data: {
            id_tenant: tenant.id,
            formaPagamentoId: forma.id,
            // `troco` guarda o que o cliente ENTREGOU, igual ao delivery.
            // Zero quando nao houve dinheiro em maos.
            troco: venda.recebido ? venda.recebido.toNumber() : 0,
            shippingPrice: 0,
            subtotal: total.toNumber(),
            preco: total.toNumber(),
            status: STATUS_BALCAO,
            origem: ORIGEM_BALCAO,
            // Retirada: ninguem leva nada ao cliente. E o que faz as telas
            // que falam de entrega nao prometerem uma que nao vai existir.
            is_retirada: true,
            tempo_estimado: 0,
            observacao: venda.observacao,
            /**
             * O nome vai para `Order_User`, que e onde o pedido SEM CADASTRO
             * ja guarda quem comprou — a esteira e a nota do delivery leem
             * `user || order_user`. Um campo novo so para o balcao faria a
             * nota precisar aprender um segundo lugar para a mesma coisa.
             * Telefone vazio porque no balcao nao se pergunta telefone.
             */
            ...(venda.cliente
              ? { order_user: { create: { nome: venda.cliente, telefone: "" } } }
              : {}),
            products: {
              create: linhas.map(({ item, produto }) => ({
                nome_produto: produto.nome,
                preco_produto: produto.preco,
                quantidade: item.quantidade,
                product: { connect: { id: produto.id } },
                complements: {
                  connect: item.complementIds.map((id) => ({ id })),
                },
              })),
            },
            statuses: {
              create: { status: STATUS_BALCAO, created_at: new Date() },
            },
          },
          select: { id: true, dataHora_order: true },
        });

        if (consumo.size > 0) {
          await aplicarMovimentos(
            tx,
            [...consumo].map(([insumoId, quantidade]) => ({
              insumoId,
              quantidade: quantidade.negated(), // venda é SAÍDA
              tipo: "SAIDA_VENDA" as const,
            })),
            { tenantId: tenant.id, orderId: ordem.id }
          );
        }

        return ordem;
      },
      { timeout: 15000 }
    );

    /**
     * SEM EVENTO DE PEDIDO NOVO. O `new_order` acende a tela da cozinha e a
     * notificação de "pedido aguardando aceite" — uma venda que ja aconteceu
     * nao esta aguardando nada, e piscaria para sempre.
     */
    /**
     * A NOTA SAI NA IMPRESSORA DA COZINHA, pelo servidor.
     *
     * Nao pelo navegador: o balcao roda num tablet, e o `print()` dali so
     * enxerga as impressoras do proprio tablet. Quem tem o fio (ou o IP) da
     * termica e esta maquina.
     *
     * E NUNCA DERRUBA A VENDA. O dinheiro ja entrou na gaveta; papel acabado
     * nao pode desfazer isso. O resultado vai na resposta para a tela poder
     * dizer "venda registrada, mas a nota nao saiu" — com a reimpressao a um
     * toque, em vez de um erro que faz a pessoa vender tudo de novo.
     */
    const impressao = await imprimirPedidoDaLoja(tenant.id, criada.id).catch((e) => ({
      ok: false as const,
      erro: e?.message ?? "falha ao imprimir",
    }));

    /**
     * A RESPOSTA CARREGA A NOTA INTEIRA. A cozinha imprime o que foi
     * GRAVADO, com os precos que o servidor decidiu — nao o que a tela
     * achava que ia gravar. Sem isso, a nota seria montada do carrinho do
     * tablet e poderia imprimir um preco que o banco nao tem.
     */
    return res.status(201).json({
      id: criada.id,
      total: total.toFixed(2),
      troco: troco === null ? null : troco.toFixed(2),
      formaPagamento: forma.nome,
      dataHora: criada.dataHora_order.toISOString(),
      cliente: venda.cliente,
      observacao: venda.observacao,
      impressao: impressao.ok
        ? { ok: true }
        : { ok: false, erro: impressao.erro, semImpressora: "semImpressora" in impressao },
      // O que o cliente ENTREGOU. A nota imprime os dois numeros — recebido
      // e troco —, e deduzir um do outro na tela daria duas contas para o
      // mesmo dinheiro.
      recebido: venda.recebido === null ? null : venda.recebido.toFixed(2),
      itens: linhas.map(({ item, produto }) => ({
        nome: produto.nome,
        quantidade: item.quantidade,
        preco: new Prisma.Decimal(produto.preco.toFixed(2)).toFixed(2),
        opcoes: item.complementIds.map((id) => {
          const opcao = opcaoPorId.get(id)!;
          return {
            nome: opcao.product.nome,
            preco: new Prisma.Decimal(
              (opcao.precoNoGrupo ?? opcao.product.preco).toFixed(2)
            ).toFixed(2),
          };
        }),
      })),
    });
  } catch (e) {
    console.error("Erro ao registrar venda de balcão:", e);
    return res.status(500).json({ error: "Erro ao registrar a venda." });
  }
};

/**
 * As vendas de balcao de um dia, da mais recente para a mais antiga.
 *
 * Existe porque elas nao aparecem na esteira: sem esta lista, quem vendeu no
 * balcao nao teria onde conferir o que registrou — nem como desfazer um erro
 * de dois minutos atras.
 */
export const listarVendas = async (req: Request, res: Response) => {
  try {
    const tenant = await tenantPorSlug(req.params.tenantSlug);
    if (!tenant) {
      return res.status(404).json({ error: "Estabelecimento não encontrado." });
    }

    const dia = ehDiaValido(req.query.dia) ? req.query.dia : hoje();
    // O dia da LOJA, nao o do servidor: a venda das 22h pertence ao dia em
    // que ela aconteceu no balcao. `dataDoDia` da a meia-noite UTC; o
    // intervalo vai dela ate a do dia seguinte, e `diaDoCaixa` confere.
    const inicio = new Date(dataDoDia(dia).getTime() + 3 * 3600_000);
    const fim = new Date(inicio.getTime() + 24 * 3600_000);

    const vendas = await prisma.order.findMany({
      where: {
        id_tenant: tenant.id,
        origem: ORIGEM_BALCAO,
        dataHora_order: { gte: inicio, lt: fim },
      },
      orderBy: { id: "desc" },
      select: {
        id: true,
        preco: true,
        troco: true,
        status: true,
        observacao: true,
        dataHora_order: true,
        formaPagamento: { select: { nome: true } },
        order_user: { select: { nome: true } },
        products: {
          select: {
            nome_produto: true,
            quantidade: true,
            preco_produto: true,
            // As opcoes vao junto porque a REIMPRESSAO tem de sair igual a
            // primeira via: uma nota sem o "sem cebola" manda a cozinha
            // montar outro lanche.
            complements: {
              select: { precoNoGrupo: true, product: { select: { nome: true, preco: true } } },
            },
          },
        },
      },
    });

    const concluidas = vendas.filter((v) => v.status !== "cancelled");
    const total = concluidas.reduce(
      (soma, v) => soma.add(new Prisma.Decimal(v.preco.toFixed(2))),
      ZERO
    );

    return res.json({
      dia,
      // O total IGNORA as canceladas: uma venda desfeita nao e faturamento,
      // e somá-la aqui faria o fechamento do balcão discordar do caixa.
      total: total.toFixed(2),
      quantidade: concluidas.length,
      vendas: vendas.map((v) => ({
        id: v.id,
        hora: v.dataHora_order.toISOString(),
        dia: diaDoCaixa(v.dataHora_order),
        total: v.preco.toFixed(2),
        recebido: v.troco > 0 ? v.troco.toFixed(2) : null,
        formaPagamento: v.formaPagamento?.nome ?? null,
        cancelada: v.status === "cancelled",
        observacao: v.observacao,
        cliente: v.order_user?.nome ?? null,
        itens: v.products.map((p) => ({
          nome: p.nome_produto,
          quantidade: p.quantidade,
          preco: p.preco_produto.toFixed(2),
          opcoes: p.complements.map((c) => ({
            nome: c.product.nome,
            preco: new Prisma.Decimal(
              (c.precoNoGrupo ?? c.product.preco).toFixed(2)
            ).toFixed(2),
          })),
        })),
      })),
    });
  } catch (e) {
    console.error("Erro ao listar vendas de balcão:", e);
    return res.status(500).json({ error: "Erro ao listar as vendas." });
  }
};
