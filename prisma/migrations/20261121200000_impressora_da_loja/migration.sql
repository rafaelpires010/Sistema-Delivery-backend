-- A impressora da cozinha, por loja.
--
-- O tablet do balcao nao imprime: `window.print()` ali so enxerga as
-- impressoras do proprio tablet, nunca a termica da cozinha. Quem envia e o
-- servidor, que roda na loja. Esta tabela guarda PARA ONDE enviar.
--
-- Duas maneiras, porque as duas existem na vida real: impressora com rede
-- propria (ESC/POS na porta 9100) e impressora USB instalada num computador e
-- compartilhada (o servidor escreve no caminho de rede dela).
--
-- Esta migration NAO mexe em Order_Product, pelo mesmo motivo das anteriores:
-- o `migrate diff` quer trocar RESTRICT por SET NULL naquela FK por drift
-- anterior a este trabalho, e isso merece decisao propria.

-- CreateTable
CREATE TABLE "ImpressoraDaLoja" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "modo" TEXT NOT NULL,
    "host" TEXT,
    "porta" INTEGER NOT NULL DEFAULT 9100,
    "caminhoWindows" TEXT,
    "colunas" INTEGER NOT NULL DEFAULT 32,
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "vias" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImpressoraDaLoja_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- Uma impressora por loja: duas configuracoes para a mesma cozinha seriam
-- duas notas, ou nenhuma, dependendo de qual linha o codigo lesse primeiro.
CREATE UNIQUE INDEX "ImpressoraDaLoja_tenantId_key" ON "ImpressoraDaLoja"("tenantId");

-- AddForeignKey
ALTER TABLE "ImpressoraDaLoja" ADD CONSTRAINT "ImpressoraDaLoja_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
