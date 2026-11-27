-- A fila de impressao, e o agente que a consome.
--
-- Enquanto o backend rodava no computador da loja, ele mesmo alcancava a
-- termica. Com o backend numa VPS isso acabou: 192.168.x.x e o caminho
-- compartilhado do Windows sao enderecos da rede da loja, e da internet eles
-- nao existem. O servidor passa a ENFILEIRAR, e um agente instalado no PC da
-- loja busca a fila e imprime de la.
--
-- A fila esta no BANCO, e nao na memoria, porque entre o pedido chegar e a
-- nota sair ha uma rede inteira e um computador que pode estar desligado.
-- Entrega direta com o PC fora do ar perderia a nota sem erro nenhum — nao ha
-- para quem reclamar quando nao ha ninguem ouvindo.
--
-- Esta migration NAO mexe em Order_Product, pelo mesmo motivo das anteriores:
-- o `migrate diff` quer trocar RESTRICT por SET NULL naquela FK por drift
-- anterior a este trabalho, e isso merece decisao propria.

-- AlterTable
ALTER TABLE "ImpressoraDaLoja"
    ADD COLUMN "viaAgente" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "tokenDoAgente" TEXT,
    ADD COLUMN "agenteVistoEm" TIMESTAMP(3);

-- CreateIndex
-- Unico no banco, e nao so no codigo: e com ele que o agente se identifica, e
-- dois tenants com o mesmo token fariam a nota de uma loja sair na outra.
CREATE UNIQUE INDEX "ImpressoraDaLoja_tokenDoAgente_key"
    ON "ImpressoraDaLoja"("tokenDoAgente");

-- CreateTable
CREATE TABLE "FilaDeImpressao" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "orderId" INTEGER,
    -- As linhas ja montadas, como a nota vai sair. O agente nao remonta nada:
    -- duas versoes do mesmo layout divergiriam no dia em que uma mudasse.
    "linhas" JSONB NOT NULL,
    -- Para onde mandar, congelado no momento em que entrou na fila: trocar a
    -- impressora no painel nao deve mudar o destino de nota ja esperando.
    "destino" JSONB NOT NULL,
    "vias" INTEGER NOT NULL DEFAULT 1,
    "colunas" INTEGER NOT NULL DEFAULT 32,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "entregueEm" TIMESTAMP(3),
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "ultimoErro" TEXT,

    CONSTRAINT "FilaDeImpressao_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- A consulta do agente e sempre a mesma: o que falta imprimir nesta loja, na
-- ordem em que entrou.
CREATE INDEX "FilaDeImpressao_tenantId_entregueEm_id_idx"
    ON "FilaDeImpressao"("tenantId", "entregueEm", "id");

-- AddForeignKey
ALTER TABLE "FilaDeImpressao"
    ADD CONSTRAINT "FilaDeImpressao_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
