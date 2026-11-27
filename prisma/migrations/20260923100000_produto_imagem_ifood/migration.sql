-- Rastreia a imagem do produto ja enviada ao CDN do iFood.
--
-- O iFood NAO aceita URL externa no campo imagePath: e um caminho dentro do CDN
-- deles, obtido por POST /catalog/v2.0/merchants/{m}/image/upload. Mandar uma
-- URL do nosso S3 ou CloudFront e aceito com HTTP 200 e produz um caminho
-- concatenado que nao carrega - falha silenciosa, sem erro em log nenhum.
--
-- ifoodImagePath    o caminho que eles devolveram, para reenviar no payload.
-- ifoodImagemOrigem o Product.img que gerou aquele caminho.
--
-- Duas colunas e nao uma porque as perguntas sao diferentes: "ja subiu alguma
-- imagem?" e "a imagem atual e a mesma que subiu?". Sem a segunda, trocar a
-- foto no painel nunca chegaria ao iFood; com so ela, cada sincronizacao
-- reenviaria a mesma foto e acumularia copias no CDN deles.

ALTER TABLE "Product" ADD COLUMN "ifoodImagePath" TEXT;
ALTER TABLE "Product" ADD COLUMN "ifoodImagemOrigem" TEXT;
