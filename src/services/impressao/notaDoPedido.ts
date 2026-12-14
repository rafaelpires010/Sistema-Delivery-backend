/**
 * A nota que sai na impressora da cozinha — delivery e balcao, a mesma folha.
 *
 * POR QUE ELA VIVE NO SERVIDOR AGORA. O balcao roda num tablet, e o
 * `window.print()` do tablet so enxerga as impressoras do tablet — nunca a
 * termica presa ao computador da cozinha. Quem imprime passou a ser o
 * servidor, que roda na loja; e quem imprime precisa saber montar a nota.
 *
 * A TELA NAO MONTA MAIS NOTA NENHUMA: ela pede as linhas prontas por HTTP.
 * Dois montadores divergiriam no primeiro ajuste de largura, e o papel diria
 * uma coisa enquanto a previa na tela dizia outra.
 */

export type ItemDaNota = {
  nome: string;
  quantidade: number;
  /** Preco do produto, sem as opcoes. */
  preco: string;
  /**
   * `quantidade` e o TOTAL da opcao na linha (por unidade do produto vezes as
   * unidades do produto) e `preco` o de UMA unidade — o mesmo par que o item
   * tem acima.
   */
  opcoes: { nome: string; quantidade: number; preco: string }[];
  observacao?: string | null;
};

export type PedidoParaNota = {
  id: number;
  /** "BALCAO" muda o cabecalho e tira endereco, telefone e taxa de entrega. */
  origem: string | null;
  quando: Date;
  cliente: string | null;
  telefone: string | null;
  endereco: string | null;
  referencia: string | null;
  retirada: boolean;
  observacao: string | null;
  formaPagamento: string | null;
  /** O que o cliente entrega (delivery) ou entregou (balcao). */
  recebido: string | null;
  itens: ItemDaNota[];
  subtotal: string;
  entrega: string;
  total: string;
};

export type LinhaDaNota = {
  texto: string;
  /** Sai em negrito — numa termica, negrito e literalmente mais tinta. */
  forte?: boolean;
};

/** 32 colunas numa bobina de 80mm; 24 numa de 58mm. */
export const COLUNAS_PADRAO = 32;

const ROTULO = 12;

function moeda(valor: string | number | null): string {
  const n = valor === null ? 0 : Number(valor);
  return (
    new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
      .format(Number.isFinite(n) ? n : 0)
      // O Intl separa "R$" do numero com espaco duro; no papel some a
      // diferenca, mas em teste e em log ela confunde.
      .replace(/ /g, " ")
  );
}

function telefoneLegivel(numero: string): string {
  const limpo = numero.replace(/\D/g, "");
  const casa = limpo.match(/^(\d{2})(\d{5})(\d{4})$/);
  return casa ? `(${casa[1]}) ${casa[2]}-${casa[3]}` : numero;
}

export function quebrar(texto: string, largura: number): string[] {
  const palavras = texto.split(/\s+/).filter(Boolean);
  if (palavras.length === 0) return [""];

  const linhas: string[] = [];
  let linha = "";
  for (const palavra of palavras) {
    if (linha.length === 0) linha = palavra;
    else if (linha.length + 1 + palavra.length <= largura) linha += ` ${palavra}`;
    else {
      linhas.push(linha);
      linha = palavra;
    }
  }
  linhas.push(linha);
  return linhas;
}

function campo(rotulo: string, valor: string, colunas: number): string {
  const etiqueta = `${rotulo}:`.padEnd(Math.max(ROTULO, rotulo.length + 2));
  const recuo = " ".repeat(etiqueta.length);
  return quebrar(valor || "N/A", Math.max(4, colunas - etiqueta.length))
    .map((linha, i) => (i === 0 ? etiqueta + linha : recuo + linha))
    .join("\n");
}

function comPreco(texto: string, preco: string, colunas: number): string[] {
  if (texto.length + preco.length + 1 <= colunas) {
    return [texto + preco.padStart(colunas - texto.length)];
  }
  return [...quebrar(texto, colunas), preco.padStart(colunas)];
}

export function linhasDaNota(
  pedido: PedidoParaNota,
  colunas = COLUNAS_PADRAO
): LinhaDaNota[] {
  const divisor = "-".repeat(colunas);
  const linhas: LinhaDaNota[] = [];
  const texto = (t: string) => linhas.push({ texto: t });
  const forte = (t: string) => linhas.push({ texto: t, forte: true });

  const deBalcao = pedido.origem === "BALCAO";

  texto(divisor);
  forte(deBalcao ? "VENDA NO BALCAO" : "DETALHES DO PEDIDO");
  texto(divisor);
  texto(campo("PEDIDO", `#${pedido.id}`, colunas));
  texto(
    campo(
      "DATA/HORA",
      pedido.quando.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
      colunas
    )
  );
  texto("");
  forte(campo("CLIENTE", pedido.cliente || "N/A", colunas));

  // No balcao ninguem pergunta telefone nem endereco: as linhas sairiam com
  // "N/A" em toda venda, ensinando a ignorar o cabecalho.
  if (!deBalcao) {
    texto(
      campo(
        "TELEFONE",
        pedido.telefone ? telefoneLegivel(pedido.telefone) : "N/A",
        colunas
      )
    );
    texto(
      campo("ENDERECO", pedido.retirada ? "Retirada no Local" : pedido.endereco || "N/A", colunas)
    );
    if (!pedido.retirada && pedido.referencia) {
      texto(campo("REF", pedido.referencia, colunas));
    }
  }
  if (pedido.observacao) forte(campo("OBS", pedido.observacao, colunas));

  texto("");
  texto(divisor);
  texto("ITENS");
  texto(divisor);

  for (const item of pedido.itens) {
    const totalDaLinha = moeda(Number(item.preco) * item.quantidade);
    for (const linha of comPreco(`${item.quantidade}x ${item.nome}`, totalDaLinha, colunas)) {
      forte(linha);
    }

    for (const opcao of item.opcoes) {
      // "1x" polui uma comanda de 32 colunas: so aparece a partir de 2.
      const rotulo = `  + ${opcao.quantidade > 1 ? `${opcao.quantidade}x ` : ""}${opcao.nome}`;
      const preco = moeda(Number(opcao.preco) * opcao.quantidade);
      texto(
        rotulo.length + preco.length + 1 <= colunas
          ? rotulo + preco.padStart(colunas - rotulo.length)
          : rotulo
      );
    }

    if (item.observacao) {
      for (const linha of quebrar(`  Obs: ${item.observacao}`, colunas)) forte(linha);
    }
  }

  texto("");
  texto(divisor);
  texto(campo("PGTO", pedido.formaPagamento || "N/A", colunas));

  /**
   * O rotulo muda com o momento: no delivery o dinheiro ainda vai chegar
   * ("troco para 50"), no balcao ja esta na mao ("recebido 50"). A diferenca
   * sai impressa nos dois casos — era conta de cabeca feita com o cliente
   * esperando, e conta errada vira dinheiro a menos na gaveta.
   */
  const entregue = Number(pedido.recebido ?? 0);
  const total = Number(pedido.total);
  if (entregue > 0) {
    texto(campo(deBalcao ? "RECEBIDO" : "TROCO PARA", moeda(entregue), colunas));
    if (entregue > total) forte(campo("TROCO", moeda(entregue - total), colunas));
  } else {
    texto(campo("TROCO PARA", "Nao", colunas));
  }

  texto("");
  texto(campo("SUBTOTAL", moeda(pedido.subtotal), colunas));
  if (!deBalcao) texto(campo("ENTREGA", moeda(pedido.entrega), colunas));
  forte(campo("TOTAL", moeda(pedido.total), colunas));
  texto(divisor);

  return linhas;
}

export function textoDaNota(pedido: PedidoParaNota, colunas = COLUNAS_PADRAO): string {
  return linhasDaNota(pedido, colunas)
    .map((l) => l.texto)
    .join("\n");
}
