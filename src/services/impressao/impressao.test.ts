import { describe, expect, it, vi } from "vitest";
import { bytesDaNota, bytesDeVarias, semAcento } from "./escpos";
import {
  COLUNAS_VALIDAS,
  destinoDa,
  lerConfiguracao,
} from "./configuracaoDaImpressora";
import { linhasDaNota, textoDaNota, type PedidoParaNota } from "./notaDoPedido";
import { enviarParaWindows } from "./enviarParaImpressora";

function pedido(sobre: Partial<PedidoParaNota> = {}): PedidoParaNota {
  return {
    id: 128,
    origem: "BALCAO",
    quando: new Date("2026-11-21T19:45:00.000Z"),
    cliente: "Joao da esquina",
    telefone: null,
    endereco: null,
    referencia: null,
    retirada: true,
    observacao: "sem cebola",
    formaPagamento: "Dinheiro",
    recebido: "100.00",
    itens: [
      {
        nome: "Porção de Onion Rings",
        quantidade: 2,
        preco: "28.90",
        opcoes: [{ nome: "Queijo mussarela", quantidade: 1, preco: "4.00" }],
      },
    ],
    subtotal: "69.80",
    entrega: "0",
    total: "69.80",
    ...sobre,
  };
}

describe("a nota no servidor", () => {
  it("respeita a largura do papel, em 32 e em 24 colunas", () => {
    for (const colunas of [24, 32]) {
      for (const linha of textoDaNota(pedido(), colunas).split("\n")) {
        expect(linha.length).toBeLessThanOrEqual(colunas);
      }
    }
  });

  it("balcão: cabeçalho próprio e sem telefone, endereço ou taxa", () => {
    const t = textoDaNota(pedido());
    expect(t).toContain("VENDA NO BALCAO");
    expect(t).not.toContain("TELEFONE");
    expect(t).not.toContain("ENTREGA");
  });

  it("delivery: cliente, telefone, endereço e taxa", () => {
    const t = textoDaNota(
      pedido({
        origem: "DELIVERY",
        retirada: false,
        telefone: "31988887777",
        endereco: "Rua A, 10 | Centro",
        recebido: "100.00",
        entrega: "8.00",
      })
    );
    expect(t).toContain("DETALHES DO PEDIDO");
    expect(t).toContain("(31) 98888-7777");
    expect(t).toContain("Rua A, 10");
    expect(t).toContain("ENTREGA");
    // No delivery o dinheiro ainda vai chegar.
    expect(t).toContain("TROCO PARA");
  });

  it("o troco sai calculado, e some quando não houve dinheiro", () => {
    expect(textoDaNota(pedido())).toContain("R$ 30,20");
    expect(textoDaNota(pedido({ recebido: null }))).toContain("TROCO PARA: Nao");
  });

  it("negrito no que a cozinha procura", () => {
    const fortes = linhasDaNota(pedido())
      .filter((l) => l.forte)
      .map((l) => l.texto);
    expect(fortes.some((t) => t.includes("Joao da esquina"))).toBe(true);
    expect(fortes.some((t) => t.includes("2x Porção"))).toBe(true);
    expect(fortes.some((t) => t.includes("TOTAL"))).toBe(true);
  });
});

describe("os bytes que vão para a térmica", () => {
  it("começa inicializando e termina cortando o papel", () => {
    const bytes = bytesDaNota([{ texto: "oi" }]);
    expect([...bytes.subarray(0, 2)]).toEqual([0x1b, 0x40]);
    // `GS V 0`: o corte que toda térmica entende. O "avança e corta" de um
    // comando só (`GS V B n`) é ignorado em silêncio pelas mais baratas — e
    // papel que não corta não dá erro nenhum, só não corta.
    expect([...bytes.subarray(-3)]).toEqual([0x1d, 0x56, 0x00]);
  });

  it("avança o papel ANTES de cortar: a lâmina fica acima da cabeça", () => {
    const bytes = bytesDaNota([{ texto: "oi" }]);
    const antesDoCorte = bytes.subarray(-8, -3);
    expect([...antesDoCorte]).toEqual([0x0a, 0x0a, 0x0a, 0x0a, 0x0a]);
  });

  it("liga e desliga o negrito em volta da linha forte", () => {
    const bytes = bytesDaNota([{ texto: "TOTAL", forte: true }]);
    const texto = bytes.toString("latin1");
    expect(texto).toContain("\x1bE\x01TOTAL\x1bE\x00");
  });

  it("tira o acento: tabela errada imprime lixo, sem acento sai igual em todas", () => {
    expect(semAcento("Porção de Onion Rings")).toBe("Porcao de Onion Rings");
    expect(semAcento("Ilma's Burguer · Balcão")).toBe("Ilma's Burguer ? Balcao");
  });

  it("não deixa passar byte alto, que algumas térmicas leem como comando", () => {
    const bytes = bytesDaNota([{ texto: "Pão çãé ☕" }]);
    for (const b of bytes.subarray(3, bytes.length - 4)) {
      expect(b).toBeLessThan(0x80);
    }
  });

  it("duas vias são a nota duas vezes, cada uma com seu corte", () => {
    const uma = bytesDaNota([{ texto: "oi" }]);
    expect(bytesDeVarias([{ texto: "oi" }], 2).length).toBe(uma.length * 2);
    // Teto: ninguém precisa de dez vias, e um erro de digitação gastaria a bobina.
    expect(bytesDeVarias([{ texto: "oi" }], 99).length).toBe(uma.length * 5);
    expect(bytesDeVarias([{ texto: "oi" }], 0).length).toBe(uma.length);
  });
});

describe("o cadastro da impressora", () => {
  const rede = { modo: "REDE", host: "192.168.18.50" };

  it("rede: porta 9100 por padrão", () => {
    const r = lerConfiguracao(rede);
    expect(r.ok && r.configuracao.porta).toBe(9100);
  });

  it("rede sem endereço é recusada no cadastro, não na hora da fila", () => {
    const r = lerConfiguracao({ modo: "REDE" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.erro).toMatch(/IP/i);
  });

  it("porta fora da faixa é recusada", () => {
    expect(lerConfiguracao({ ...rede, porta: 0 }).ok).toBe(false);
    expect(lerConfiguracao({ ...rede, porta: 70000 }).ok).toBe(false);
    expect(lerConfiguracao({ ...rede, porta: "9100" }).ok).toBe(true);
  });

  it("windows: exige as duas barras do compartilhamento", () => {
    expect(lerConfiguracao({ modo: "WINDOWS", caminhoWindows: "EPSON" }).ok).toBe(false);
    expect(
      lerConfiguracao({ modo: "WINDOWS", caminhoWindows: "\\\\PC-COZINHA\\EPSON" }).ok
    ).toBe(true);
  });

  it("colunas só o que existe em bobina", () => {
    expect(lerConfiguracao({ ...rede, colunas: 33 }).ok).toBe(false);
    for (const c of COLUNAS_VALIDAS) {
      expect(lerConfiguracao({ ...rede, colunas: c }).ok).toBe(true);
    }
  });

  it("vias de 1 a 5", () => {
    expect(lerConfiguracao({ ...rede, vias: 0 }).ok).toBe(false);
    expect(lerConfiguracao({ ...rede, vias: 6 }).ok).toBe(false);
    expect(lerConfiguracao({ ...rede, vias: 2 }).ok).toBe(true);
  });

  it("recém-cadastrada nasce ligada", () => {
    const r = lerConfiguracao(rede);
    expect(r.ok && r.configuracao.ativa).toBe(true);
    const desligada = lerConfiguracao({ ...rede, ativa: false });
    expect(desligada.ok && desligada.configuracao.ativa).toBe(false);
  });

  it("cadastro pela metade não vira destino: não imprimir é melhor que mentir", () => {
    expect(destinoDa({ modo: "REDE", host: null, porta: 9100, caminhoWindows: null })).toBeNull();
    expect(
      destinoDa({ modo: "WINDOWS", host: null, porta: 9100, caminhoWindows: null })
    ).toBeNull();
    expect(
      destinoDa({ modo: "REDE", host: "10.0.0.5", porta: 9100, caminhoWindows: null })
    ).toEqual({ modo: "REDE", host: "10.0.0.5", porta: 9100 });
  });
});

describe("o envio para a impressora do Windows", () => {
  it("manda os bytes pelo spooler, e some com o arquivo temporario", async () => {
    const chamadas: string[][] = [];
    const executar = vi.fn(async (comando: string, argumentos: string[]) => {
      chamadas.push([comando, ...argumentos]);
      return { ok: true as const };
    });

    const r = await enviarParaWindows(Buffer.from("oi"), "\\\\PC\\EPSON", 1000, executar);
    expect(r.ok).toBe(true);
    expect(chamadas[0][0]).toBe("cmd");
    expect(chamadas[0]).toContain("/b");
    expect(chamadas[0][chamadas[0].length - 1]).toBe("\\\\PC\\EPSON");
  });

  it("falha diz o que fazer, e não só 'erro'", async () => {
    const executar = vi.fn(async () => ({ ok: false as const, erro: "O nome especificado nao e reconhecido" }));
    const r = await enviarParaWindows(Buffer.from("oi"), "\\\\PC\\EPSON", 1000, executar);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.erro).toMatch(/COMPARTILHADA/);
  });
});
