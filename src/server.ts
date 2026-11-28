import "dotenv/config";
import express from "express";
import cors from "cors";
import http from "http";
import path from "path";
import { Server } from "socket.io";

import { prisma } from "./lib/prisma";
import { conferirAmbiente } from "./lib/conferirAmbiente";
import { iniciarWorkerIfood } from "./services/ifood/workerIfood";

import adminRoutes from "./routes/painel-delivery/admin";
import tenantRoutes from "./routes/tenantRouter";
import productRoutes from "./routes/productRouter";
import categoriesRouter from "./routes/categoriesRouter";
import orderRouter from "./routes/orderRouter";
import addressRouter from "./routes/addressRouter";
import auth from "./routes/auth";
import shippingRoutes from "./routes/shippingRoutes";
import bannerRoute from "./routes/bannerRoute";
import cupomRouter from "./routes/cupomRouter";
import formaPagamentoRouter from "./routes/formaPagamentoRouter";
import vendasRouter from "./routes/vendasRouter";
import superAdminRoutes from "./routes/painel-adm/superAdmin";
import agenteDeImpressaoRoutes from "./routes/agenteDeImpressao";

/**
 * O servidor fala HTTP puro, numa porta alta, sempre — em desenvolvimento e em
 * producao.
 *
 * QUEM TERMINA O TLS E O NGINX, e nao este processo. A versao anterior lia
 * /etc/letsencrypt direto e escutava na 443, o que custava caro de tres
 * maneiras:
 *
 *   - porta abaixo de 1024 exige root, entao o Node inteiro rodava como root;
 *   - /etc/letsencrypt/live so e legivel por root, o que reforcava o item
 *     acima;
 *   - o dominio ficava escrito no codigo, e trocar de dominio virava deploy.
 *
 * Com o nginx na frente, o processo roda como usuario comum, numa porta que
 * nao precisa de privilegio, e a renovacao do certificado acontece sem
 * reiniciar o backend. O codigo deixa de saber em que dominio esta.
 */

/**
 * Antes de qualquer coisa: o .env esta completo?
 *
 * Uma variavel que so e lida la na frente — no cadastro de produto com foto,
 * por exemplo — transforma uma instalacao incompleta num defeito que aparece
 * horas depois, longe da causa. Aqui o processo nao sobe, e o log diz o nome
 * da variavel.
 */
conferirAmbiente();

const app = express();

/**
 * Atras de proxy: sem isto o Express enxerga o IP do nginx em toda requisicao
 * — todo cliente vira 127.0.0.1 — e trata como http o que chegou por https.
 * O `1` e a quantidade de proxies na frente: so o nginx.
 */
app.set("trust proxy", 1);

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

/**
 * Imagem nova vai para o S3 (middlewares/upload.ts). Esta pasta serve o que
 * ficou gravado em disco antes dessa mudanca: tirar a rota agora quebraria a
 * foto de produto cadastrado la atras.
 */
app.use("/uploads", express.static(path.join(__dirname, "../uploads")));

app.get("/health", (_req, res) => res.json({ ok: true }));

app.use("/admin", adminRoutes);
// Fora de /admin: o agente se autentica por token de loja, nao por JWT de
// pessoa. Ver routes/agenteDeImpressao.ts.
app.use("/", agenteDeImpressaoRoutes);
app.use("/super-admin", superAdminRoutes);
app.use(
  "/",
  tenantRoutes,
  productRoutes,
  categoriesRouter,
  orderRouter,
  addressRouter,
  auth,
  shippingRoutes,
  bannerRoute,
  cupomRouter,
  formaPagamentoRouter,
  vendasRouter
);

/**
 * O ultimo da fila: erro que ninguem tratou vira 500 com corpo JSON.
 *
 * Os quatro parametros sao a assinatura que o Express usa para reconhecer um
 * tratador de erro. Tirar o `_proximo`, mesmo sem usar, faz o Express tratar
 * isto como rota comum e o erro passa direto.
 */
app.use(
  (
    erro: any,
    _req: express.Request,
    res: express.Response,
    _proximo: express.NextFunction
  ) => {
    console.error("[erro nao tratado]", erro);
    if (res.headersSent) return;
    res.status(500).json({ error: "Erro interno do servidor." });
  }
);

const servidor = http.createServer(app);

const io = new Server(servidor, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  },
});

const emProducao = process.env.NODE_ENV === "production";

io.on("connection", (socket) => {
  console.log(`Socket conectado: ${socket.id}`);

  socket.on("joinRoom", ({ tenantId }) => {
    if (!tenantId) return;
    socket.join(`tenant-${tenantId}`);
    console.log(`Cliente ${socket.id} entrou na sala: tenant-${tenantId}`);
  });

  socket.on("disconnect", () => {
    console.log(`Socket desconectado: ${socket.id}`);
  });

  // Log de todo evento recebido: util para depurar, caro para deixar ligado em
  // producao — o painel manda evento a cada acao, e isso enche o disco.
  if (!emProducao) {
    socket.onAny((evento, ...dados) => {
      console.log(`Evento recebido: ${evento}`, dados);
    });
  }
});

app.set("socketio", io);

/**
 * UMA INSTANCIA SO. O worker do iFood vive dentro deste processo, e dois
 * processos fazendo polling na mesma fila disputam os mesmos eventos: os dois
 * leem o pedido, um confirma o evento (acknowledgment) e o outro fica com a
 * mao vazia. Por isso nada de PM2 em modo cluster nem replicas no compose.
 */
iniciarWorkerIfood(prisma, io);

/**
 * UMA REQUISICAO NAO DERRUBA O SERVIDOR.
 *
 * Express 4 nao captura promessa rejeitada de handler `async`: ela vira
 * unhandledRejection, e o Node 20 mata o processo por padrao. Foi o que
 * aconteceu com a `CLOUDFRONT_IMAGENS_URL` ausente — cada tentativa de
 * cadastrar produto derrubava a API inteira, levando junto os sockets de
 * todas as lojas, os pedidos em voo e o worker do iFood.
 *
 * Aqui o erro e registrado e o processo segue. A requisicao que falhou fica
 * sem resposta e o navegador acusa erro de rede — ruim, mas incomparavelmente
 * melhor do que derrubar todo mundo. O `conferirAmbiente` acima existe para
 * que a causa mais provavel disto nem chegue a subir.
 */
process.on("unhandledRejection", (motivo) => {
  console.error("[promessa rejeitada sem tratamento]", motivo);
});

/**
 * Excecao sincrona fora de requisicao E motivo para sair: o estado do
 * processo depois dela nao e confiavel, e o container reinicia limpo.
 */
process.on("uncaughtException", (erro) => {
  console.error("[excecao nao capturada] encerrando para reiniciar limpo:", erro);
  process.exit(1);
});

const porta = Number(process.env.PORT ?? 9000);

servidor.listen(porta, () => {
  console.log(
    emProducao
      ? `Servidor rodando na porta ${porta} (TLS no nginx)`
      : `🚀 Dev Server rodando em http://localhost:${porta}`
  );
});
