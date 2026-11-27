import { PrismaClient } from "@prisma/client";
import { recalcularDisponibilidade } from "../services/estoque/recalcularDisponibilidade";

/**
 * Recalcula `Product.disponivel` de todos os produtos com ficha, em todas as
 * lojas. Rode uma vez: `npm run estoque:recalcular`.
 *
 * POR QUE ISTO PRECISA EXISTIR
 *
 * `disponivel` e um campo DERIVADO: o backend o reescreve dentro da transacao
 * de cada movimento de estoque (`aplicarMovimentos` chama
 * `recalcularDisponibilidade` no fim). O mecanismo esta correto — e so so
 * dispara quando um movimento acontece.
 *
 * O recalculo entrou no sistema depois que o estoque ja estava em uso. Todo
 * produto cujo ultimo movimento e anterior a essa data carrega o valor padrao
 * do banco (`true`) ate alguem mexer no saldo dele de novo. Na base de
 * desenvolvimento havia exatamente esse caso: "Romeu e Julieta Duplo" marcado
 * como disponivel com o Queijo Mussarela que ele consome em -250 — o cardapio
 * oferecendo o que a cozinha nao tem como montar.
 *
 * Nenhuma migracao preencheu isso porque migracao de schema nao sabe calcular
 * ficha tecnica. Dai um script, e nao um `UPDATE`.
 *
 * Uma loja que nunca usou o modulo de estoque nao e afetada: sem ficha
 * tecnica, `recalcularDisponibilidade` nao toca no produto e ele segue
 * disponivel, que e o certo.
 */
async function main() {
  const prisma = new PrismaClient();

  try {
    const tenants = await prisma.tenant.findMany({
      select: { id: true, slug: true, estoqueFechaCardapio: true },
    });

    for (const tenant of tenants) {
      const insumos = await prisma.insumo.findMany({
        where: { tenantId: tenant.id },
        select: { id: true },
      });

      if (insumos.length === 0) {
        console.log(`${tenant.slug}: sem insumos, nada a recalcular.`);
        continue;
      }

      const antes = await prisma.product.findMany({
        where: { id_tenant: tenant.id },
        select: { id: true, nome: true, disponivel: true },
      });

      // Mesma funcao que roda em producao a cada movimento — e nao uma copia
      // da regra aqui dentro, que poderia divergir dela na proxima mudanca.
      await prisma.$transaction((tx) =>
        recalcularDisponibilidade(
          tx,
          tenant.id,
          insumos.map((i) => i.id)
        )
      );

      const depois = await prisma.product.findMany({
        where: { id_tenant: tenant.id },
        select: { id: true, nome: true, disponivel: true },
      });

      const porId = new Map(antes.map((p) => [p.id, p.disponivel]));
      const mudaram = depois.filter((p) => porId.get(p.id) !== p.disponivel);

      // `disponivel` e calculado igual em qualquer loja; quem decide se ele
      // esconde o produto e Tenant.estoqueFechaCardapio. O relato precisa
      // dizer a verdade da loja, senao o log afirma que produto saiu do
      // cardapio numa loja onde nada sai.
      const fecha = tenant.estoqueFechaCardapio;
      console.log(
        `${tenant.slug}: ${depois.length} produto(s) avaliado(s), ${mudaram.length} mudou/mudaram.` +
          (fecha ? "" : " (esta loja nao deixa o estoque fechar o cardapio)")
      );
      for (const p of mudaram) {
        const virou = p.disponivel
          ? fecha
            ? "voltou ao cardapio"
            : "voltou a ter insumo"
          : fecha
          ? "saiu do cardapio (sem insumo)"
          : "ficou sem insumo (segue no cardapio)";
        console.log(`  ${p.nome}: ${virou}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
