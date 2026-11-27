-- CreateEnum
CREATE TYPE "StatusFornecedor" AS ENUM ('ATIVO', 'INATIVO', 'PENDENTE');

-- AlterTable
ALTER TABLE "Insumo" ADD COLUMN     "fornecedorPadraoId" INTEGER;

-- AlterTable
ALTER TABLE "StockLote" ADD COLUMN     "fornecedorId" INTEGER;

-- CreateTable
CREATE TABLE "Fornecedor" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "codigo" TEXT,
    "nome" TEXT NOT NULL,
    "cnpj" TEXT,
    "tipo" TEXT,
    "categoria" TEXT,
    "status" "StatusFornecedor" NOT NULL DEFAULT 'ATIVO',
    "pessoaContato" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "telefone" TEXT NOT NULL,
    "endereco" TEXT,
    "cidade" TEXT,
    "uf" TEXT,
    "condicoesPagamento" TEXT,
    "fornecedorDesde" TIMESTAMP(3),
    "observacoes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Fornecedor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Fornecedor_tenantId_idx" ON "Fornecedor"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Fornecedor_tenantId_nome_key" ON "Fornecedor"("tenantId", "nome");

-- CreateIndex
CREATE UNIQUE INDEX "Fornecedor_tenantId_codigo_key" ON "Fornecedor"("tenantId", "codigo");

-- CreateIndex
CREATE UNIQUE INDEX "Fornecedor_tenantId_cnpj_key" ON "Fornecedor"("tenantId", "cnpj");

-- AddForeignKey
ALTER TABLE "Insumo" ADD CONSTRAINT "Insumo_fornecedorPadraoId_fkey" FOREIGN KEY ("fornecedorPadraoId") REFERENCES "Fornecedor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fornecedor" ADD CONSTRAINT "Fornecedor_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLote" ADD CONSTRAINT "StockLote_fornecedorId_fkey" FOREIGN KEY ("fornecedorId") REFERENCES "Fornecedor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

