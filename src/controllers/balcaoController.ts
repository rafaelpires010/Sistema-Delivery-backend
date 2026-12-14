import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { aplicarMovimentos } from "../services/estoque/aplicarMovimentos";
import { consumoDoCarrinho, explodirFicha } from "../services/estoque/explodirFicha";
import { carregarFichas } from "../services/estoque/carregarFichas";
import { precoDaOpcao, somaDasOpcoes } from "../services/cardapio/precoDaOpcao";
import { agruparEscolhas } from "../services/pedido/agruparEscolhas";
import {
  validarEscolhas,
  type EscolhaDeOpcao,
  type GrupoParaValidar,
} from "../services/pedido/validarEscolhas";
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
import { montarItensDaResposta } from "../services/balcao/respostaDaVenda";
import { opcoesDaLinha, opcoesPorLinha } from "../services/pedido/opcoesDoPedido";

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
     * AS REGRAS DO LOJISTA VALEM AQUI TAMBEM, ANTES DE QUALQUER ESCRITA.
     *
     * O balcao decidia preco no servidor (que e o caminho certo, e o delivery
     * acabou de copia-lo) mas nao validava escolha nenhuma: `min_escolha`,
     * `max_escolha` e `max_por_opcao` so existiam na tela do tablet. A mesma
     * regra valendo num caminho e nao no outro e pior que nao valer em
     * nenhum — e o balcao e o caminho que a loja usa o dia inteiro.
     *
     * MESMA FORMA DO `createOrder` (orderController.ts): agrupar, ler os
     * grupos do produto e do tenant, `validarEscolhas`, 400 com a mensagem
     * que o validador produz. Duas implementacoes da mesma regra divergem.
     *
     * O payload do balcao diz "2x" REPETINDO o id, e `validarEscolhas` conta
     * unidades somadas em `{ id, quantidade }`: sem `agruparEscolhas` no meio,
     * quatro repeticoes passariam como quatro escolhas de uma unidade e o
     * limite por opcao nunca seria testado.
     */
    const grupoCache = new Map<number, GrupoParaValidar[]>();
    const gruposDoProduto = async (productId: number) => {
      const cacheado = grupoCache.get(productId);
      if (cacheado) return cacheado;
      // Os grupos vem do PRODUTO e do TENANT, a mesma clausula do
      // `createOrder`. Grupo inativo fica de fora: ele nao cobra minimo nem
      // oferece opcao.
      const grupos = await prisma.complements.findMany({
        where: {
          id_tenant: tenant.id,
          ativo: true,
          products: { some: { id: productId } },
        },
        select: {
          id: true,
          nome: true,
          titulo: true,
          min_escolha: true,
          max_escolha: true,
          max_por_opcao: true,
          items: { select: { id: true, ativo: true } },
        },
      });
      grupoCache.set(productId, grupos);
      return grupos;
    };

    /** As escolhas de cada item, agrupadas, na ordem de `venda.itens`. */
    const escolhasPorItem: EscolhaDeOpcao[][] = [];
    for (const item of venda.itens) {
      const { escolhas, invalidas } = agruparEscolhas(item.complementIds);
      /**
       * `lerVenda` ja recusa id que nao seja inteiro positivo, entao hoje
       * `invalidas` nao tem como ser > 0 por aqui. Fica porque e a mesma
       * forma do `createOrder` e porque descartar escolha em silencio grava a
       * venda SEM a opcao: o cliente paga menos e a cozinha monta outro
       * lanche. Se um dia a leitura do corpo afrouxar, isto e o que recusa.
       */
      if (invalidas > 0) {
        return res.status(400).json({
          error: "Há opção inválida na venda.",
          details: { complementosInvalidos: invalidas },
        });
      }

      /**
       * RODA SEMPRE, inclusive com a lista vazia — e assim que `min_escolha`
       * passa a existir no servidor. Validar so quando o tablet mandou alguma
       * opcao deixaria o grupo obrigatorio ser pulado simplesmente nao
       * mandando nada, que e a forma mais facil de burlar.
       */
      const violacoes = validarEscolhas(
        await gruposDoProduto(item.productId),
        escolhas
      );
      if (violacoes.length > 0) {
        return res.status(400).json({
          // A mensagem nomeia o grupo como ele aparece no cardapio; sem isso
          // quem esta no caixa leria "complemento 37" com o cliente na frente.
          error: violacoes[0].mensagem,
          details: { violacoes },
        });
      }

      escolhasPorItem.push(escolhas);
    }

    /**
     * O preco de cada linha: o do produto mais as opcoes, pela MESMA funcao
     * que o pedido de delivery usa. Duas contas para o mesmo preco acabariam
     * divergindo, e o balcao cobraria diferente da vitrine pelo mesmo lanche.
     *
     * `opcoes` carrega QUANTAS unidades e por QUANTO cada unidade saiu — os
     * dois numeros que a tabela nova grava e que a junção antiga nao tem onde
     * guardar. O preco e o RESOLVIDO (`precoNoGrupo ?? preco do produto`),
     * pela mesma `precoDaOpcao` que `somaDasOpcoes` usa na linha acima: um
     * `precoNoGrupo` de 0 e decisao do lojista e sobrevive como 0.
     */
    const linhas = venda.itens.map((item, indice) => {
      const produto = porId.get(item.productId)!;
      const escolhidas = item.complementIds.map((id) => opcaoPorId.get(id)!);
      const precoUnitario = new Prisma.Decimal(produto.preco.toFixed(2)).add(
        new Prisma.Decimal(somaDasOpcoes(escolhidas).toFixed(2))
      );
      const opcoesDaLinha = escolhasPorItem[indice].map((escolha) => ({
        id_complement: escolha.id,
        quantidade: escolha.quantidade,
        preco_unitario: precoDaOpcao(opcaoPorId.get(escolha.id)!),
      }));
      return { item, produto, precoUnitario, opcoes: opcoesDaLinha };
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
            // As linhas da venda NAO entram aninhadas aqui: cada uma e criada
            // logo abaixo para que o seu `id` volte, e e com esse id que a
            // opcao e gravada na tabela nova. Mapear de volta o resultado de
            // um create aninhado seria ambiguo com o mesmo produto duas vezes
            // na mesma venda.
            statuses: {
              create: { status: STATUS_BALCAO, created_at: new Date() },
            },
          },
          select: { id: true, dataHora_order: true },
        });

        /**
         * DUAL-WRITE: a opcao vai para as DUAS tabelas, na mesma transacao da
         * venda. Igual ao `createOrder` — e pelo mesmo motivo.
         *
         * `Order_Product_Complement` e a ligacao de verdade — quantidade e
         * preco congelado. `Order_Product.complements` (a junção implicita
         * `_ComplementToOrder_Product`) tem unico em (A,B): A LINHA LEGADA E
         * UMA SOMBRA SEM QUANTIDADE, UM PAR POR OPCAO DISTINTA. "2x Bacon"
         * fisicamente nao cabe nela, entao leitor legado conta a menos e
         * re-precifica durante a janela de migracao — ISSO E ESPERADO, NAO E
         * BUG (desenho §7.2).
         *
         * Nao "consertar" apagando a escrita legada: a 2a via do balcao
         * (`listarVendas`, logo abaixo neste arquivo) e a COMANDA DA COZINHA
         * ainda leem `complements`, e sem ela a venda sairia SEM OPCAO
         * NENHUMA, em silencio, no unico lugar onde ninguem olha uma tela.
         *
         * A tabela nova vai por SQL cru: o Prisma Client gerado nesta maquina
         * ainda nao a conhece (`prisma generate` falha com EPERM aqui).
         */
        for (const { item, produto, opcoes: opcoesDaLinha } of linhas) {
          const linhaDaVenda = await tx.order_Product.create({
            data: {
              order: { connect: { id: ordem.id } },
              product: { connect: { id: produto.id } },
              nome_produto: produto.nome,
              preco_produto: produto.preco,
              quantidade: item.quantidade,
              // A sombra legada: um par por opcao distinta, sem quantidade.
              complements: {
                connect: opcoesDaLinha.map((o) => ({ id: o.id_complement })),
              },
            },
            select: { id: true },
          });

          for (const opcao of opcoesDaLinha) {
            // `quantidade` e a da OPCAO, nao a do produto, e e POR UNIDADE DO
            // PRODUTO — nao o total da linha (2 lanches x 2 bacons grava 2 e
            // 2, que sao quatro bacons). Os dois campos tem o mesmo nome e o
            // mesmo tipo, a um nivel de distancia. E o `@default(1)` do schema
            // torna a coluna opcional no create, o que faz um escritor
            // distraido gravar 1 em silencio — que e o bug que esta feature
            // existe para consertar.
            await tx.$executeRawUnsafe(
              `INSERT INTO "Order_Product_Complement" ("id_order_product", "id_complement", "quantidade", "preco_unitario") VALUES ($1, $2, $3, $4)`,
              linhaDaVenda.id,
              opcao.id_complement,
              opcao.quantidade,
              opcao.preco_unitario
            );
          }
        }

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
    // O try cobre tambem o throw SINCRONO de `imprimirPedidoDaLoja`, que o
    // `.catch` sozinho nao pega.
    let impressao: Awaited<ReturnType<typeof imprimirPedidoDaLoja>>;
    try {
      impressao = await imprimirPedidoDaLoja(tenant.id, criada.id);
    } catch (e: any) {
      console.error(`Venda ${criada.id} gravada; falha ao imprimir a nota:`, e);
      impressao = { ok: false as const, erro: e?.message ?? "falha ao imprimir" };
    }

    /**
     * A RESPOSTA CARREGA A NOTA INTEIRA. A cozinha imprime o que foi
     * GRAVADO, com os precos que o servidor decidiu — nao o que a tela
     * achava que ia gravar. Sem isso, a nota seria montada do carrinho do
     * tablet e poderia imprimir um preco que o banco nao tem.
     *
     * NADA POS-COMMIT PODE VIRAR ERRO PARA O OPERADOR (mesma regra do
     * `createOrder`): a venda ja foi cobrada e o estoque ja baixou, e um 500
     * aqui faria o operador refazer a venda, duplicando as duas coisas. O
     * essencial (id, total, forma) e montado primeiro, de dados que ja estao
     * em maos; a impressao e os itens sao enfeite, cada um protegido, e a resposta
     * nunca depende deles.
     */
    let itens: ReturnType<typeof montarItensDaResposta> = [];
    try {
      itens = montarItensDaResposta(linhas, (id) => opcaoPorId.get(id)?.product.nome);
    } catch (e) {
      console.error(`Venda ${criada.id} gravada; falha ao montar os itens da resposta:`, e);
    }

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
      itens,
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
            id: true,
            nome_produto: true,
            quantidade: true,
            preco_produto: true,
            // As opcoes vao junto porque a REIMPRESSAO tem de sair igual a
            // primeira via: uma nota sem o "sem cebola" manda a cozinha
            // montar outro lanche.
            complements: {
              select: { id: true, precoNoGrupo: true, product: { select: { nome: true, preco: true } } },
            },
          },
        },
      },
    });

    // A quantidade da opcao vive na tabela nova; `complements` e a sombra
    // legada, usada so para linha que a nova nao tem (pedido do codigo antigo).
    const novas = await opcoesPorLinha(vendas.flatMap((v) => v.products.map((p) => p.id)));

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
          opcoes: opcoesDaLinha(novas.get(p.id), p.complements).map((o) => ({
            nome: o.nome,
            quantidade: o.quantidade * p.quantidade,
            preco: new Prisma.Decimal(o.preco_unitario.toFixed(2)).toFixed(2),
          })),
        })),
      })),
    });
  } catch (e) {
    console.error("Erro ao listar vendas de balcão:", e);
    return res.status(500).json({ error: "Erro ao listar as vendas." });
  }
};
