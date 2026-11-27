-- FINANCEIRO: fluxo de caixa, dividas fixas e contas a pagar.
--
-- Esta migration NAO mexe em Order_Product. O `prisma migrate diff` quis
-- derrubar e recriar Order_Product_id_produto_fkey trocando RESTRICT por
-- SET NULL, porque o schema declara a relacao como opcional e o banco esta
-- em RESTRICT. E drift anterior a este trabalho, e aplica-lo aqui mudaria o
-- que acontece com o HISTORICO DE PEDIDOS quando um produto e excluido --
-- de "o banco recusa" para "as linhas antigas perdem o produto em
-- silencio". Isso merece decisao propria, nao uma carona numa migration de
-- financeiro.

-- CreateEnum
CREATE TYPE "TipoDeLancamento" AS ENUM ('ENTRADA', 'SAIDA');

-- CreateEnum
CREATE TYPE "EscopoDeRecebimento" AS ENUM ('CANAL', 'FORMA_PAGAMENTO');

-- CreateTable
CREATE TABLE "RegraDeRecebimento" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "escopo" "EscopoDeRecebimento" NOT NULL,
    "chave" TEXT NOT NULL,
    "prazoDias" INTEGER NOT NULL DEFAULT 0,
    "taxaPercentual" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegraDeRecebimento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoriaFinanceira" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "nome" TEXT NOT NULL,
    "tipo" "TipoDeLancamento" NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CategoriaFinanceira_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DespesaFixa" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "nome" TEXT NOT NULL,
    "categoriaId" INTEGER,
    "valor" DECIMAL(18,2) NOT NULL,
    "diaVencimento" INTEGER NOT NULL,
    "inicio" DATE NOT NULL,
    "fim" DATE,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "observacao" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DespesaFixa_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lancamento" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "tipo" "TipoDeLancamento" NOT NULL,
    "descricao" TEXT NOT NULL,
    "valor" DECIMAL(18,2) NOT NULL,
    "vencimento" DATE NOT NULL,
    "pagoEm" DATE,
    "categoriaId" INTEGER,
    "despesaFixaId" INTEGER,
    "competencia" DATE,
    "fornecedorId" INTEGER,
    "observacao" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lancamento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RegraDeRecebimento_tenantId_idx" ON "RegraDeRecebimento"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "RegraDeRecebimento_tenantId_escopo_chave_key" ON "RegraDeRecebimento"("tenantId", "escopo", "chave");

-- CreateIndex
CREATE INDEX "CategoriaFinanceira_tenantId_tipo_idx" ON "CategoriaFinanceira"("tenantId", "tipo");

-- CreateIndex
CREATE UNIQUE INDEX "CategoriaFinanceira_tenantId_tipo_nome_key" ON "CategoriaFinanceira"("tenantId", "tipo", "nome");

-- CreateIndex
CREATE INDEX "DespesaFixa_tenantId_ativo_idx" ON "DespesaFixa"("tenantId", "ativo");

-- CreateIndex
CREATE INDEX "Lancamento_tenantId_vencimento_idx" ON "Lancamento"("tenantId", "vencimento");

-- CreateIndex
CREATE INDEX "Lancamento_tenantId_pagoEm_idx" ON "Lancamento"("tenantId", "pagoEm");

-- CreateIndex
CREATE UNIQUE INDEX "Lancamento_despesaFixaId_competencia_key" ON "Lancamento"("despesaFixaId", "competencia");

-- AddForeignKey
ALTER TABLE "RegraDeRecebimento" ADD CONSTRAINT "RegraDeRecebimento_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoriaFinanceira" ADD CONSTRAINT "CategoriaFinanceira_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DespesaFixa" ADD CONSTRAINT "DespesaFixa_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DespesaFixa" ADD CONSTRAINT "DespesaFixa_categoriaId_fkey" FOREIGN KEY ("categoriaId") REFERENCES "CategoriaFinanceira"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lancamento" ADD CONSTRAINT "Lancamento_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lancamento" ADD CONSTRAINT "Lancamento_categoriaId_fkey" FOREIGN KEY ("categoriaId") REFERENCES "CategoriaFinanceira"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lancamento" ADD CONSTRAINT "Lancamento_despesaFixaId_fkey" FOREIGN KEY ("despesaFixaId") REFERENCES "DespesaFixa"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lancamento" ADD CONSTRAINT "Lancamento_fornecedorId_fkey" FOREIGN KEY ("fornecedorId") REFERENCES "Fornecedor"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ------------------------------------------------------------------
-- Invariantes que o Prisma nao modela.
-- ------------------------------------------------------------------

-- Dia de vencimento e dia de mes. 0 ou 32 nunca produziriam ocorrencia.
ALTER TABLE "DespesaFixa"
  ADD CONSTRAINT "despesa_fixa_dia_valido"
  CHECK ("diaVencimento" BETWEEN 1 AND 31);

-- Despesa de valor zero ou negativo nao e despesa.
ALTER TABLE "DespesaFixa"
  ADD CONSTRAINT "despesa_fixa_valor_positivo"
  CHECK ("valor" > 0);

-- Uma despesa que termina antes de comecar nao gera mes nenhum, e a tela
-- ficaria mostrando um cadastro que nao faz nada.
ALTER TABLE "DespesaFixa"
  ADD CONSTRAINT "despesa_fixa_periodo_coerente"
  CHECK ("fim" IS NULL OR "fim" >= "inicio");

-- O sinal do dinheiro e o `tipo`, nunca o sinal do numero. Valor negativo
-- criaria uma segunda forma de dizer "saida", e as duas somariam errado.
ALTER TABLE "Lancamento"
  ADD CONSTRAINT "lancamento_valor_positivo"
  CHECK ("valor" > 0);

-- O indice unico (despesaFixaId, competencia) e o que impede pagar o
-- aluguel de marco duas vezes. No Postgres, NULL nao colide com NULL: uma
-- ocorrencia gravada com despesaFixaId preenchido e competencia nula
-- escaparia dele inteiro. Os dois andam juntos ou nenhum dos dois existe.
ALTER TABLE "Lancamento"
  ADD CONSTRAINT "lancamento_competencia_com_molde"
  CHECK (("despesaFixaId" IS NULL) = ("competencia" IS NULL));

-- Competencia identifica um MES. Guardar 15/03 e 20/03 como competencias
-- diferentes do mesmo marco furaria o indice unico acima.
ALTER TABLE "Lancamento"
  ADD CONSTRAINT "lancamento_competencia_e_primeiro_do_mes"
  CHECK ("competencia" IS NULL OR EXTRACT(DAY FROM "competencia") = 1);

-- Prazo negativo seria dinheiro chegando antes da venda.
ALTER TABLE "RegraDeRecebimento"
  ADD CONSTRAINT "regra_recebimento_prazo_nao_negativo"
  CHECK ("prazoDias" >= 0);

-- Taxa acima de 100% faria a venda virar saida de caixa.
ALTER TABLE "RegraDeRecebimento"
  ADD CONSTRAINT "regra_recebimento_taxa_valida"
  CHECK ("taxaPercentual" >= 0 AND "taxaPercentual" <= 100);
