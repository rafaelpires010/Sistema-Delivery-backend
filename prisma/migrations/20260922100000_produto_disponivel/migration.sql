-- Disponibilidade derivada do estoque, separada da intencao do lojista.
--
-- `ativo` continua sendo dele: e o que ele ligou ou desligou no painel.
-- `disponivel` e calculado do saldo — falso quando algum insumo da ficha
-- tecnica nao da nem para uma unidade. O produto so aparece quando os dois
-- sao verdadeiros.
--
-- Uma coluna so nao serviria: se o sistema escrevesse em `ativo` quando o
-- queijo acaba, ninguem mais distinguiria "o dono desligou" de "acabou o
-- queijo" — e quando o queijo voltasse, reativar automaticamente poderia
-- religar um produto que o dono tinha tirado do ar de proposito.
--
-- DEFAULT true para nao esconder nada na migracao: produto sem ficha tecnica
-- permanece disponivel, e o recalculo so mexe em quem tem ficha.

ALTER TABLE "Product" ADD COLUMN "disponivel" BOOLEAN NOT NULL DEFAULT true;
