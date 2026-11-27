# ==============================================================================
# Imagem do backend. Duas etapas: uma compila, a outra so roda.
#
# A separacao nao e enfeite. A etapa de compilacao precisa de TypeScript, do
# CLI do Prisma e de tudo que e devDependency; a de execucao nao precisa de
# nada disso. Mandar as duas juntas para a VPS seria subir o compilador junto
# com o programa — imagem maior, superficie maior, e nada em troca.
# ==============================================================================

FROM node:20-slim AS compilacao

WORKDIR /app

# O Prisma precisa do OpenSSL para escolher o engine certo. Sem ele o
# `generate` ate passa, mas o cliente reclama em tempo de execucao.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# package.json e schema antes do resto: enquanto esses dois nao mudarem, o
# Docker reaproveita a camada do `npm ci`, que e a parte lenta.
# `whatsapp-web.js` esta no package.json e nenhum arquivo do projeto o usa; ele
# arrasta o Puppeteer, que baixa um Chromium inteiro no `npm ci`. Centenas de
# MB e varios minutos de build numa VPS pequena, para codigo que nao roda.
# Enquanto a dependencia nao sai do package.json, isto impede o download.
ENV PUPPETEER_SKIP_DOWNLOAD=true

COPY package*.json ./
COPY prisma ./prisma
RUN npm ci

COPY . .
RUN npx prisma generate && npm run build


FROM node:20-slim AS execucao

WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# `whatsapp-web.js` esta no package.json e nenhum arquivo do projeto o usa; ele
# arrasta o Puppeteer, que baixa um Chromium inteiro no `npm ci`. Centenas de
# MB e varios minutos de build numa VPS pequena, para codigo que nao roda.
# Enquanto a dependencia nao sai do package.json, isto impede o download.
ENV PUPPETEER_SKIP_DOWNLOAD=true

COPY package*.json ./
COPY prisma ./prisma
RUN npm ci --omit=dev

# O cliente do Prisma e gerado, nao baixado: `npm ci` sozinho nao o produz.
# Vem pronto da etapa anterior em vez de rodar o `generate` de novo aqui, que
# exigiria o CLI (devDependency) na imagem final.
COPY --from=compilacao /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=compilacao /app/dist ./dist

# Usuario sem privilegio, que a imagem do Node ja traz. Processo que escuta na
# rede nao tem por que poder escrever na propria instalacao.
USER node

EXPOSE 9000
CMD ["node", "dist/server.js"]
