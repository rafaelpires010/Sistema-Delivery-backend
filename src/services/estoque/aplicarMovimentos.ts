import { Prisma, TipoMovimento } from "@prisma/client";
import { recalcularDisponibilidade } from "./recalcularDisponibilidade";
import { ordenarFefo, type LoteConsumivel } from "./ordenarFefo";

export type MovimentoInput = {
  insumoId: number;
  quantidade: Prisma.Decimal;      // COM SINAL: negativo = saída
  tipo: TipoMovimento;
  custoUnitario?: Prisma.Decimal;  // obrigatório quando cria lote
  validade?: Date | null;
  /** Quem forneceu esta remessa. So em entrada que cria lote — e FATO
   *  historico do lote, nunca reescrito depois. A preferencia mutavel
   *  mora em Insumo.fornecedorPadraoId e nao chega aqui. */
  fornecedorId?: number | null;          // só em entrada que cria lote
  // Três estados, não dois — `null` é distinto de `undefined` aqui:
  //   número  -> aplica NAQUELE lote (estorno de venda com lote real);
  //   null    -> estorno de venda PRÉ-LOTE (a venda original tem loteId
  //              NULL): grava loteId NULL no razão também, em vez de ir
  //              ao lote virtual como um ajuste comum — ver
  //              aplicarReversaoSemLote() para o porquê;
  //   undefined -> sem alvo explícito, aplicarMovimentos decide o caminho
  //              (cria lote / vai ao virtual / consome FEFO).
  loteId?: number | null;
  /**
   * QUANDO O FATO ACONTECEU, quando isso não é "agora".
   *
   * Existe para a compra registrada com atraso: comprei sábado, lancei
   * segunda. Sem isto a saída de caixa cai na segunda e o extrato mente
   * sobre o dia em que a mercadoria chegou — o caixa lê `created_at`
   * destas linhas (ver financeiro/carregarMovimentos) e não tem outra
   * data para ler.
   *
   * SÓ MEXE NO CARIMBO, EM NADA MAIS. A ordem do razão é por `id`
   * (sempre a de inserção), o FEFO é por validade, e o `saldoApos` é o
   * saldo real no instante da gravação. Uma linha com data no passado
   * não reescreve o passado: ela só diz a que dia pertence.
   *
   * `undefined` = agora, que é o caso de toda venda, perda e ajuste.
   */
  quando?: Date;
};

/**
 * O que aconteceu com cada movimento da lista, na ORDEM DA ENTRADA.
 *
 * `entrada` é o mesmo objeto que o chamador passou — a identidade é o que
 * liga o resultado à linha de origem, porque a função reordena a lista
 * por insumo antes de aplicar (a ordem de trava é o que evita deadlock) e
 * um índice numérico apontaria para outra linha.
 *
 * `loteId` é o lote CRIADO, quando o movimento cria lote. É isso que liga
 * uma nota de compra ao razão: sem o elo, o documento e o estoque são
 * dois registros paralelos que podem discordar sem ninguém notar.
 */
export type ResultadoDoMovimento = {
  entrada: MovimentoInput;
  loteId: number | null;
};

export type OrigemMovimento = {
  tenantId: number;
  orderId?: number;
  userTenantId?: number;
  motivo?: string;
};

const ZERO = new Prisma.Decimal(0);

/** Tipos que CRIAM lote novo. Ajuste positivo NÃO está aqui: vai ao virtual. */
const CRIA_LOTE: TipoMovimento[] = ["ENTRADA_COMPRA", "PRODUCAO_ENTRADA"];

/**
 * Grava movimentos no razão e atualiza os lotes e o agregado, na mesma
 * transação.
 *
 * CONTRATO DE PRÉ-AGREGAÇÃO: o chamador deve agrupar por insumo+tipo os
 * movimentos desta lista ANTES de chamar esta função. O índice único
 * stock_movement_pedido_unico (orderId, insumoId, tipo, loteId — SQL cru,
 * ver migration 20260827130000_estoque_movimento_pedido_unico_null_seguro)
 * permite só uma linha de StockMovement por combinação desses quatro
 * campos quando orderId não é nulo; duas entradas deste array para o
 * mesmo insumo+tipo sob o mesmo orderId, por exemplo, fariam o segundo
 * INSERT do razão violar o índice e abortar a transação inteira. Dentro
 * de UMA entrada, o consumo FEFO já acumula por lote internamente (ver
 * consumirFefo) - é só entre entradas distintas desta lista que a
 * responsabilidade de agregar é do chamador.
 *
 * Cinco caminhos, decididos por `loteId`, tipo e sinal:
 *   1. `loteId` número      -> aplica NAQUELE lote (estorno com lote real)
 *   2. `loteId` null        -> reversão de venda PRÉ-LOTE: credita o lote
 *      virtual, mas grava loteId NULL no razão (ver aplicarReversaoSemLote)
 *   3. tipo em CRIA_LOTE    -> cria lote novo
 *   4. positivo, outro tipo -> lote virtual (ajuste sem procedência)
 *   5. negativo             -> consome FEFO, sobra vai ao virtual
 *
 * ORDEM DE TRAVA: antes de decidir o caminho, travarLotesDoInsumo() trava
 * TODOS os lotes do insumo (real e virtual), numa sequência FIXA e IGUAL
 * para os quatro caminhos:
 *   (a) garante e trava o lote virtual PRIMEIRO, fora da ordem de id
 *       (garantirLoteVirtual: INSERT ... ON CONFLICT DO NOTHING, depois
 *       SELECT ... FOR UPDATE);
 *   (b) só depois trava todo o resto (o virtual entra de novo aqui,
 *       redundante mas inofensivo) em ordem crescente de `id`.
 * É essa sequência fixa - virtual sempre primeiro, "fora de ordem" - que
 * faz toda transação concorrente pedir as travas na MESMA sequência. A
 * ordem crescente de id sozinha não bastaria: sem o prefixo do virtual, o
 * caminho 1 (loteId explícito) travaria só o lote alvo, e duas transações
 * de estorno em lotes diferentes do mesmo insumo poderiam se cruzar (A
 * trava o lote 5 e quer o 9, B trava o 9 e quer o 5 - deadlock).
 *
 * ISSO SÓ VALE PARA QUEM PASSA POR travarLotesDoInsumo(). A função é
 * exportada exatamente para ser a ÚNICA forma correta de travar os lotes
 * de um insumo: qualquer código, dentro ou fora deste módulo, que precise
 * ler/travar StockLote por conta própria DEVE chamá-la em vez de montar
 * sua própria query. Duas violações já aconteceram em produção, ambas
 * batendo em 40P01 contra uma venda concorrente no mesmo insumo:
 *   - travar "Stock" antes dos lotes (a ordem inversa da que
 *     recalcularAgregado usa - Stock é sempre o ÚLTIMO recurso tocado
 *     neste módulo, nunca o primeiro);
 *   - travar só `StockLote ... WHERE quantidade > 0 FOR UPDATE`, pulando o
 *     lote virtual - que fica em 0 no estado normal e por isso NUNCA
 *     aparece num filtro `quantidade > 0`, mesmo travarLotesDoInsumo
 *     travando-o sempre, incondicionalmente, como (a) acima.
 * Não existe "isso elimina o deadlock" para quem contorna
 * travarLotesDoInsumo - só para quem chama esta função.
 *
 * A mesma trava fecha, de brinde, o lost-update do agregado: sem ela,
 * duas ENTRADA_COMPRA concorrentes no mesmo insumo cada uma computaria
 * SUM(StockLote) sem ver o INSERT ainda não commitado da outra, e a
 * segunda escrita em Stock.quantidade apagaria a primeira - a
 * reconciliação acusaria divergência sem nenhum UPDATE incorreto visível.
 *
 * O FEFO acontece em memória, sobre linhas já travadas por
 * travarLotesDoInsumo. Nenhuma trava nova é adquirida depois de reordenar.
 */
export async function aplicarMovimentos(
  tx: Prisma.TransactionClient,
  movimentos: MovimentoInput[],
  origem: OrigemMovimento
): Promise<ResultadoDoMovimento[]> {
  const ordenados = [...movimentos].sort((a, b) => a.insumoId - b.insumoId);
  const resultados = new Map<MovimentoInput, number | null>();

  for (const mov of ordenados) {
    const { virtualId, lotes } = await travarLotesDoInsumo(
      tx, mov.insumoId, origem.tenantId
    );

    let loteDoMovimento: number | null;
    if (mov.loteId === null) {
      // ANTES de `mov.loteId !== undefined` de propósito: `null` também
      // passa nesse teste (null !== undefined), e cairia no caminho 1 com
      // um loteId que não existe em `lotes`, estourando "lote null não
      // encontrado".
      loteDoMovimento = await aplicarReversaoSemLote(tx, mov, origem, virtualId);
    } else if (mov.loteId !== undefined) {
      loteDoMovimento = await aplicarEmLote(tx, mov, origem, mov.loteId, lotes);
    } else if (CRIA_LOTE.includes(mov.tipo)) {
      loteDoMovimento = await criarLoteEMovimento(tx, mov, origem);
    } else if (mov.quantidade.greaterThan(0)) {
      loteDoMovimento = await aplicarEmLote(tx, mov, origem, virtualId, lotes);
    } else {
      loteDoMovimento = await consumirFefo(tx, mov, origem, virtualId, lotes);
    }
    resultados.set(mov, loteDoMovimento);
    await recalcularAgregado(tx, mov.insumoId, origem.tenantId);
  }

  // A disponibilidade dos produtos sai daqui de dentro, e nao de cada chamador.
  // Enquanto era responsabilidade do call site, entrada de compra, perda e
  // ajuste de inventario passavam sem recalcular — o insumo voltava e o produto
  // continuava fora do cardapio. Aqui nao ha o que esquecer: todo movimento
  // passa por esta funcao, e o recalculo vai na mesma transacao da baixa.
  await recalcularDisponibilidade(
    tx,
    origem.tenantId,
    [...new Set(ordenados.map((m) => m.insumoId))]
  );

  // Na ordem em que o CHAMADOR passou, não na de aplicação: quem chamou
  // raciocina sobre a lista que escreveu.
  return movimentos.map((entrada) => ({
    entrada,
    loteId: resultados.get(entrada) ?? null,
  }));
}

/** INSERT ... ON CONFLICT DO NOTHING sobre o índice parcial. Atômico. */
async function garantirLoteVirtual(
  tx: Prisma.TransactionClient, insumoId: number, tenantId: number
): Promise<number> {
  await tx.$executeRaw`
    INSERT INTO "StockLote" ("tenantId","insumoId","quantidadeInicial",
                             quantidade,"custoUnitario",validade,"semOrigem",
                             created_at, updated_at)
    VALUES (${tenantId}, ${insumoId}, 0, 0, 0, NULL, true, NOW(), NOW())
    ON CONFLICT ("insumoId") WHERE "semOrigem" = true DO NOTHING
  `;
  const [linha] = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM "StockLote"
    WHERE "insumoId" = ${insumoId} AND "semOrigem" = true
    FOR UPDATE
  `;
  return linha.id;
}

/**
 * Trava TODOS os lotes (real e virtual) de um insumo, na sequência fixa
 * descrita na docstring de aplicarMovimentos: virtual primeiro, fora de
 * ordem, depois todo o resto em ordem crescente de id. Chamada no início
 * do loop, para TODO movimento, antes de qualquer if que escolha caminho -
 * é isso que torna a sequência de trava idêntica entre transações e fecha
 * o lost-update do agregado (ver docstring acima).
 *
 * EXPORTADA de propósito: é a ÚNICA forma correta de travar os lotes de um
 * insumo. Qualquer chamador fora deste módulo que precise ler/travar
 * StockLote (para calcular um custo médio, por exemplo) DEVE usar esta
 * função em vez de montar sua própria SELECT ... FOR UPDATE - ver a
 * docstring de aplicarMovimentos para o histórico de dois chamadores que
 * não usaram e deadlockaram contra uma venda concorrente. Chamar de novo
 * na mesma transação (aplicarMovimentos sempre chama, mesmo que o
 * chamador já tenha chamado antes) é redundante mas inofensivo - a
 * transação já detém as travas, então o segundo SELECT ... FOR UPDATE só
 * confirma o que já era verdade, sem bloquear.
 */
export async function travarLotesDoInsumo(
  tx: Prisma.TransactionClient, insumoId: number, tenantId: number
): Promise<{ virtualId: number; lotes: LoteConsumivel[] }> {
  const virtualId = await garantirLoteVirtual(tx, insumoId, tenantId);

  const lotes = await tx.$queryRaw<LoteConsumivel[]>`
    SELECT id, quantidade, "custoUnitario", validade, "semOrigem"
    FROM "StockLote"
    WHERE "insumoId" = ${insumoId}
    ORDER BY id
    FOR UPDATE
  `;

  return { virtualId, lotes };
}

async function criarLoteEMovimento(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento
): Promise<number> {
  if (mov.custoUnitario === undefined) {
    throw new Error(
      `Movimento ${mov.tipo} no insumo ${mov.insumoId} exige custoUnitario.`
    );
  }
  const lote = await tx.stockLote.create({
    data: {
      tenantId: origem.tenantId,
      insumoId: mov.insumoId,
      quantidadeInicial: ZERO,
      quantidade: mov.quantidade,
      custoUnitario: mov.custoUnitario,
      validade: mov.validade ?? null,
      fornecedorId: mov.fornecedorId ?? null,
      semOrigem: false,
      // O lote nasce no dia da compra, como o movimento: um lote de hoje
      // com um movimento de sábado seriam duas versões do mesmo fato.
      ...(mov.quando ? { created_at: mov.quando } : {}),
    },
  });
  await gravarMovimento(tx, mov, origem, lote.id, mov.quantidade, mov.custoUnitario);
  return lote.id;
}

/**
 * Aplica um delta a um lote já existente. Não trava nada: o lote já veio
 * travado em `lotes`, preenchido por travarLotesDoInsumo antes de decidir
 * o caminho.
 */
async function aplicarEmLote(
  tx: Prisma.TransactionClient, mov: MovimentoInput,
  origem: OrigemMovimento, loteId: number, lotes: LoteConsumivel[]
): Promise<number> {
  const lote = lotes.find((l) => l.id === loteId);
  if (!lote) {
    throw new Error(`Lote ${loteId} não encontrado ao aplicar movimento.`);
  }
  const custo = mov.custoUnitario ?? lote.custoUnitario;
  await tx.stockLote.update({
    where: { id: loteId },
    data: { quantidade: lote.quantidade.add(mov.quantidade) },
  });
  await gravarMovimento(tx, mov, origem, loteId, mov.quantidade, custo);
  return loteId;
}

/**
 * Reverte uma SAIDA_VENDA pré-lote (a venda original tem `loteId` NULL —
 * nunca pôde ser backfilled, o trigger append-only recusa UPDATE). Grava
 * a linha do razão com `loteId` NULL também, espelhando a venda original,
 * em vez de ir ao lote virtual como um ajuste comum (`aplicarEmLote` com
 * `virtualId`) iria.
 *
 * Por quê: um SEGUNDO estorno da MESMA venda pré-lote — reabertura do
 * pedido (cancelar -> descancelar -> cancelar de novo, ver
 * orderController.ts) — precisa colidir com o primeiro sob
 * stock_movement_pedido_unico (índice único parcial, NULLS NOT DISTINCT,
 * ver migration 20260827130000_estoque_movimento_pedido_unico_null_seguro).
 * Isso só é possível se AMBAS as linhas tiverem loteId NULL: NULLS NOT
 * DISTINCT faz duas linhas com loteId NULL colidirem entre si, mas NUNCA
 * faz NULL colidir com um valor concreto (verificado empiricamente contra
 * o Postgres real - não é intuição). Se este estorno fosse gravado com
 * loteId=virtualId (o caminho comum de "positivo sem lote explícito"), um
 * SEGUNDO estorno da mesma venda escreveria o MESMO virtualId de novo e
 * colidiria correndo - MAS um estorno pré-migração já existente (gravado
 * quando o conceito de lote nem existia, loteId NULL por construção)
 * NUNCA colidiria com um virtualId novo, porque NULL e um inteiro
 * concreto nunca são iguais em índice nenhum, com ou sem NULLS NOT
 * DISTINCT. É exatamente esse buraco que fazia um pedido pré-lote já
 * cancelado uma vez (antes desta migração de lote existir) poder ser
 * descancelado e cancelado de novo hoje, creditando o estoque uma segunda
 * vez em silêncio, sem violar nenhuma constraint.
 *
 * O saldo credita o lote virtual (não há lote real de origem para uma
 * venda que nunca teve lote) — mas soma em `quantidadeInicial` e
 * `quantidade` NO MESMO PASSO, não só em `quantidade`. Se só `quantidade`
 * subisse, a invariante de nível LOTE (StockLote.quantidade ==
 * quantidadeInicial + SUM(movimentos com loteId = este lote)) quebraria
 * para o lote virtual: sua quantidade teria subido sem nenhum movimento
 * apontando para ele (este movimento aponta loteId=NULL, não virtualId).
 * Subir os dois campos junto mantém a equação balanceada nos dois lados,
 * e fecha a invariante de nível RAZAO pela MESMA lógica que a migração
 * usou para os lotes-ponte (ver migration 20260827115615_estoque_lote):
 * `quantidadeInicial` existe exatamente para representar saldo cuja
 * origem não pode ser expressa como `loteId` num StockMovement.
 */
async function aplicarReversaoSemLote(
  tx: Prisma.TransactionClient, mov: MovimentoInput,
  origem: OrigemMovimento, virtualId: number
): Promise<null> {
  if (mov.quantidade.lessThanOrEqualTo(0)) {
    throw new Error(
      `Reversão sem lote (loteId null) exige quantidade positiva; ` +
      `recebido ${mov.quantidade.toString()} no insumo ${mov.insumoId}.`
    );
  }
  await tx.stockLote.update({
    where: { id: virtualId },
    data: {
      quantidade: { increment: mov.quantidade },
      quantidadeInicial: { increment: mov.quantidade },
    },
  });
  await gravarMovimento(
    tx, mov, origem, null, mov.quantidade, mov.custoUnitario ?? ZERO
  );
  // Nenhum lote NOVO: o credito foi para o virtual, que ja existia.
  return null;
}

/**
 * Consome FEFO sobre lotes já travados (travarLotesDoInsumo). Acumula o
 * delta por loteId num Map antes de escrever: se o lote virtual tiver
 * saldo positivo (de um ajuste anterior), ele participa do FEFO como
 * qualquer lote e PODE também receber a sobra sem cobertura no mesmo
 * movimento - duas linhas de StockMovement para o mesmo loteId sob o
 * mesmo orderId+tipo violariam o índice stock_movement_pedido_unico
 * (migration 20260827130000; substituiu o @@unique do Prisma de mesmas
 * colunas, que esta onda dropou por não suportar NULLS NOT DISTINCT).
 * Por isso emite no máximo UM movimento por lote ao final, com o delta
 * total.
 */
async function consumirFefo(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento,
  virtualId: number, travados: LoteConsumivel[]
): Promise<null> {
  const deltas = new Map<number, Prisma.Decimal>();
  const custos = new Map<number, Prisma.Decimal>();

  let restante = mov.quantidade.negated();   // positivo: quanto falta consumir

  for (const lote of ordenarFefo(travados)) {
    if (restante.lessThanOrEqualTo(0)) break;
    const tirar = Prisma.Decimal.min(lote.quantidade, restante);
    deltas.set(lote.id, (deltas.get(lote.id) ?? ZERO).sub(tirar));
    custos.set(lote.id, lote.custoUnitario);
    restante = restante.sub(tirar);
  }

  if (restante.greaterThan(0)) {
    // Sem cobertura: o resto vai ao virtual, sem custo (0) - não há
    // procedência para precificar essa fatia. Acumula no mesmo delta caso
    // o virtual já tenha entrado no loop acima (saldo positivo herdado de
    // ajuste ou, em lotes legados de migração, com custoUnitario != 0).
    //
    // As duas fatias (coberta pelo loop, a custo real; descoberta, a custo
    // 0) só podem gerar UMA linha de StockMovement para este loteId (ver
    // docstring da função) - então o custo dessa linha tem que ser a MÉDIA
    // ponderada das duas fatias, não a fatia descoberta sobrescrevendo a
    // coberta com 0 liso. Sobrescrever subprecificaria a fatia que teve
    // procedência real: um virtual legado com custoUnitario = 0,30 cobrindo
    // metade de uma saída de 100 apareceria a custo 0 no razão inteiro, em
    // vez de 0,15 (a média correta), e isso é um erro fica gravado para
    // sempre - o razão é append-only.
    const custoAnterior = custos.get(virtualId);
    const coberto = deltas.get(virtualId)?.negated() ?? ZERO; // já positivo
    deltas.set(virtualId, (deltas.get(virtualId) ?? ZERO).sub(restante));
    if (custoAnterior !== undefined && coberto.greaterThan(0)) {
      const totalQtd = coberto.add(restante);
      // descoberto entra a custo 0 na média: só o termo do coberto soma.
      custos.set(virtualId, coberto.mul(custoAnterior).div(totalQtd));
    } else {
      custos.set(virtualId, ZERO);
    }
  }

  // Uma atualização + um movimento por lote, na ordem em que cada lote foi
  // tocado pela primeira vez (FEFO, depois virtual) - preserva o saldoApos
  // incremental correto: cada gravarMovimento lê o SUM depois do UPDATE
  // imediatamente anterior, nunca depois de todos de uma vez.
  for (const [loteId, delta] of deltas) {
    const atual = travados.find((l) => l.id === loteId)?.quantidade ?? ZERO;
    await tx.stockLote.update({
      where: { id: loteId },
      data: { quantidade: atual.add(delta) },
    });
    await gravarMovimento(tx, mov, origem, loteId, delta, custos.get(loteId)!);
  }
  // Saida toca varios lotes e nao cria nenhum: nao ha um lote a devolver.
  return null;
}

async function gravarMovimento(
  tx: Prisma.TransactionClient, mov: MovimentoInput, origem: OrigemMovimento,
  loteId: number | null, quantidade: Prisma.Decimal, custoUnitario: Prisma.Decimal
): Promise<void> {
  const [{ saldo }] = await tx.$queryRaw<{ saldo: Prisma.Decimal }[]>`
    SELECT COALESCE(SUM(quantidade), 0) AS saldo
    FROM "StockLote" WHERE "insumoId" = ${mov.insumoId}
  `;
  await tx.stockMovement.create({
    data: {
      tenantId: origem.tenantId,
      insumoId: mov.insumoId,
      tipo: mov.tipo,
      quantidade,
      custoUnitario,
      saldoApos: saldo,
      loteId,
      orderId: origem.orderId,
      motivo: origem.motivo,
      userTenantId: origem.userTenantId,
      // A data do FATO, quando nao e agora — ver MovimentoInput.quando.
      // So o carimbo muda: `saldoApos` acima e o saldo real deste
      // instante, e a ordem do razao continua sendo a de insercao.
      ...(mov.quando ? { created_at: mov.quando } : {}),
    },
  });
}

/**
 * Stock.quantidade é agregado dos lotes - leitura rápida, não fonte de
 * verdade. Só é seguro contra lost-update porque o chamador (o loop de
 * aplicarMovimentos) já passou por travarLotesDoInsumo antes de chegar
 * aqui, e mantém a trava até o fim da transação.
 */
async function recalcularAgregado(
  tx: Prisma.TransactionClient, insumoId: number, tenantId: number
): Promise<void> {
  const [{ total }] = await tx.$queryRaw<{ total: Prisma.Decimal }[]>`
    SELECT COALESCE(SUM(quantidade), 0) AS total
    FROM "StockLote" WHERE "insumoId" = ${insumoId}
  `;
  await tx.stock.upsert({
    where: { insumoId },
    create: { tenantId, insumoId, quantidade: total },
    update: { quantidade: total },
  });
}
