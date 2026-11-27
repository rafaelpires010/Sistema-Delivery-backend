-- Titulo do grupo de complementos: o texto que o CLIENTE le no cardapio,
-- separado do nome que identifica o grupo no painel.
--
-- Fica NULL de proposito: null significa "nao personalizado" e cai no nome.
-- Copiar o nome agora congelaria o texto do cliente no nome antigo assim que
-- alguem renomeasse o grupo.
ALTER TABLE "Complements" ADD COLUMN "titulo" TEXT;
