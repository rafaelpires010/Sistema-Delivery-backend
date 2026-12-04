import { PrismaClient } from "@prisma/client";

/**
 * Cria (ou atualiza) uma loja descartavel para ver a vitrine de sugestoes
 * funcionando: `npm run loja-teste:criar`.
 *
 * POR QUE ISTO PRECISA EXISTIR
 *
 * Nao ha tenant de homologacao, e a unica loja de verdade atende cliente. Testar
 * a vitrine nela seria mexer no cardapio de quem esta vendendo. Esta loja
 * (`vitrine-teste`) existe so no banco local e pode ser apagada sem aviso.
 *
 * O QUE ELA PRECISA MOSTRAR
 *
 * Alem do caso feliz, duas opcoes existem para provocar os dois visuais que
 * mais provavelmente saem errados:
 *  - Suco natural: SEM FOTO (`img` nulo). O cartao precisa de um espaco
 *    neutro no lugar da imagem, nao de um buraco quebrado.
 *  - Batata frita: `precoNoGrupo: 0`. Zero significa "ja pago no combo" e
 *    deve aparecer como "Incluso", nunca "+ R$ 0,00". O preco do produto
 *    continua 12, de proposito: e a diferenca entre nulo (herda o preco) e
 *    zero (nao cobra) que a tela precisa respeitar.
 *
 * `ativo: true` e `disponivel: true` sao gravados EXPLICITAMENTE em todo
 * produto, mesmo sendo o default do schema. A pagina do produto esconde
 * opcao de produto inativo ou esgotado; se um dia o default mudar, o script
 * sumiria justamente com as opcoes que existe para exibir. "Sem foto" nao e
 * produto desligado.
 *
 * IDEMPOTENCIA
 *
 * Product, Category, Complements e Complement nao tem chave unica de negocio
 * no schema, entao o upsert e feito na mao por (loja, nome) e, no vinculo, por
 * (grupo, produto). Rodar duas vezes atualiza as mesmas linhas.
 *
 * Nunca toca em outra loja: tudo e filtrado pelo id do tenant de teste.
 */

const SLUG = "vitrine-teste";

// Imagens externas estaveis; o script nao sobe arquivo para o S3 da loja real.
const foto = (semente: string) => `https://picsum.photos/seed/${semente}/600/600`;

/**
 * Os nomes que valem como "este mesmo item" na hora de procurar.
 *
 * O upsert manual e por (loja, nome), e as lojas de teste criadas antes de os
 * acentos serem corrigidos guardam o nome sem acento. Procurando pelos dois,
 * rodar o script de novo RENOMEIA o produto que ja existe em vez de criar um
 * segundo ao lado — o que trocaria o id da URL de teste e deixaria duas
 * vitrines no mesmo produto.
 */
const nomesEquivalentes = (nome: string) => [
  ...new Set([nome, nome.normalize("NFD").replace(/[̀-ͯ]/g, "")]),
];

async function main() {
  const prisma = new PrismaClient();

  try {
    const tenant = await prisma.tenant.upsert({
      where: { slug: SLUG },
      update: { nome: "Loja de Teste (descartável)", status: true },
      create: {
        slug: SLUG,
        nome: "Loja de Teste (descartável)",
        main_color: "#d97706",
        OnClose: false,
        status: true,
      },
    });

    let categoria = await prisma.category.findFirst({
      where: { id_tenant: tenant.id, nome: "Teste" },
    });
    categoria = categoria
      ? await prisma.category.update({
          where: { id: categoria.id },
          data: { ativo: true },
        })
      : await prisma.category.create({
          data: { id_tenant: tenant.id, nome: "Teste", ativo: true },
        });

    async function produto(
      nome: string,
      preco: number,
      img: string | null,
      isComplement: boolean
    ) {
      const dados = {
        nome,
        preco,
        img,
        isComplement,
        ativo: true,
        disponivel: true,
      };
      const existente = await prisma.product.findFirst({
        where: { id_tenant: tenant.id, nome: { in: nomesEquivalentes(nome) } },
      });
      return existente
        ? prisma.product.update({ where: { id: existente.id }, data: dados })
        : prisma.product.create({
            data: { ...dados, id_tenant: tenant.id, id_category: categoria!.id },
          });
    }

    const principal = await produto(
      "Hambúrguer de Teste",
      30,
      foto("hamburguer-teste"),
      false
    );
    const refri = await produto(
      "Refrigerante lata",
      8,
      foto("refrigerante-teste"),
      true
    );
    const suco = await produto("Suco natural", 9, null, true);
    const batata = await produto(
      "Batata frita média",
      12,
      foto("batata-teste"),
      true
    );

    const dadosGrupo = {
      titulo: "Que tal uma bebida?",
      ativo: true,
      destaque: true,
      min_escolha: 0,
      max_escolha: 3,
    };
    const grupoExistente = await prisma.complements.findFirst({
      where: { id_tenant: tenant.id, nome: { in: nomesEquivalentes("Sugestões") } },
    });
    const grupo = grupoExistente
      ? await prisma.complements.update({
          where: { id: grupoExistente.id },
          data: { ...dadosGrupo, nome: "Sugestões" },
        })
      : await prisma.complements.create({
          data: { ...dadosGrupo, nome: "Sugestões", id_tenant: tenant.id },
        });

    // Liga o grupo ao produto principal; `set` e idempotente por natureza.
    await prisma.complements.update({
      where: { id: grupo.id },
      data: { products: { set: [{ id: principal.id }] } },
    });

    const opcoes: Array<[typeof refri, number | null]> = [
      [refri, null],
      [suco, null],
      [batata, 0],
    ];
    for (const [p, precoNoGrupo] of opcoes) {
      const existente = await prisma.complement.findFirst({
        where: { complementsId: grupo.id, productId: p.id },
      });
      const dados = { ativo: true, precoNoGrupo };
      if (existente) {
        await prisma.complement.update({ where: { id: existente.id }, data: dados });
      } else {
        await prisma.complement.create({
          data: { ...dados, complementsId: grupo.id, productId: p.id },
        });
      }
    }

    console.log(`Loja de teste pronta: slug "${tenant.slug}" (id ${tenant.id}).`);
    console.log(`Abra o produto id ${principal.id} ("${principal.nome}").`);
    console.log(
      `API: GET /${tenant.slug}/products/${principal.id}  |  grupo id ${grupo.id}`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
