-- Quantas vezes a MESMA opcao pode ser levada (2 Coca-Colas iguais).
-- Diferente de max_escolha, que conta opcoes DISTINTAS.
-- NULL = sem repeticao, que e o comportamento de hoje.
ALTER TABLE "Complements" ADD COLUMN "max_por_opcao" INTEGER;
