import { arredondarPreco } from "./preco";

/**
 * Traduz o payload de GET /order/v1.0/orders/{id} para as nossas tabelas.
 *
 * Só traduz — não grava e não decide efeito colateral. Quem resolve se o
 * pedido vira Venda ou baixa estoque é o efeitosDoPedido, a partir do isTest
 * que este mapeamento preserva.
 *
 * Formato conferido contra um pedido real da loja de teste, guardado em
 * __fixtures__/pedidoPlaced.json.
 */

export type PedidoIfood = {
  id: string;
  displayId: string;
  isTest?: boolean;
  orderType: string;
  items: ItemIfoodPedido[];
  customer: ClienteIfood;
  delivery?: { deliveryAddress?: EnderecoIfood };
  total: {
    subTotal: number;
    deliveryFee: number;
    orderAmount: number;
    additionalFees: number;
    benefits: number;
  };
};

/** Resolve o externalCode de um item do iFood para o id do nosso Product. */
export type ItemIfoodPedido = {
  name: string;
  externalCode: string;
  quantity: number;
  totalPrice: number;
};

export type ClienteIfood = {
  name: string;
  phone?: { number?: string; localizer?: string };
};

export type EnderecoIfood = {
  streetName: string;
  streetNumber: string;
  postalCode: string;
  neighborhood: string;
  city: string;
  state: string;
  complement?: string;
};

export type EnderecoMapeado = {
  rua: string;
  numero: string;
  cep: string;
  bairro: string;
  cidade: string;
  estado: string;
  complemento: string | null;
};

export type ResolverProduto = (externalCode: string) => number | null;

export type ItemMapeado = {
  nome_produto: string;
  preco_produto: number;
  quantidade: number;
  /** Nulo quando o item nao casa com nenhum produto nosso. */
  id_produto: number | null;
};

export type PedidoMapeado = {
  order: {
    status: "received";
    origem: "IFOOD";
    isTest: boolean;
    ifoodDisplayId: string;
    subtotal: number;
    shippingPrice: number;
    taxaServico: number;
    desconto: number;
    preco: number;
    is_retirada: boolean;
  };
  itens: ItemMapeado[];
  cliente: { nome: string; telefone: string; email: null };
  endereco: EnderecoMapeado | null;
};

export function mapearPedido(
  pedido: PedidoIfood,
  resolver: ResolverProduto
): PedidoMapeado {
  return {
    order: {
      status: "received",
      origem: "IFOOD",
      isTest: pedido.isTest === true,
      ifoodDisplayId: pedido.displayId,
      subtotal: arredondarPreco(pedido.total.subTotal),
      shippingPrice: arredondarPreco(pedido.total.deliveryFee),
      taxaServico: arredondarPreco(pedido.total.additionalFees),
      desconto: arredondarPreco(pedido.total.benefits),
      preco: arredondarPreco(pedido.total.orderAmount),
      is_retirada: pedido.orderType === "TAKEOUT",
    },
    itens: pedido.items.map((i) => ({
      nome_produto: i.name,
      // totalPrice, nao unitPrice: ja inclui opcoes e customizacoes. Enquanto
      // nao houver mapeamento de complemento, esse valor ficaria perdido.
      preco_produto: arredondarPreco(i.totalPrice),
      quantidade: i.quantity,
      id_produto: resolver(i.externalCode),
    })),
    cliente: {
      nome: pedido.customer.name,
      telefone: telefoneDoCliente(pedido.customer),
      // O iFood nao fornece e-mail do cliente. Inventar um sujaria a base.
      email: null,
    },
    endereco: mapearEndereco(pedido.delivery?.deliveryAddress),
  };
}

/**
 * O iFood nao entrega o telefone do cliente: manda uma linha 0800 e um ramal
 * temporario que expira. Guardar so o 0800 deixaria o operador sem como ligar.
 */
function telefoneDoCliente(c: ClienteIfood): string {
  const numero = c.phone?.number ?? "";
  const ramal = c.phone?.localizer;
  return ramal ? numero + " ramal " + ramal : numero;
}

function mapearEndereco(e?: EnderecoIfood): EnderecoMapeado | null {
  if (!e) return null;
  return {
    rua: e.streetName,
    numero: e.streetNumber,
    cep: e.postalCode,
    bairro: e.neighborhood,
    cidade: e.city,
    estado: e.state,
    complemento: e.complement ?? null,
  };
}
