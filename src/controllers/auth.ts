import { Request, RequestHandler, Response } from "express";
import { signupSchema } from "../schema/signup";
import {
  creatUser,
  findUserByEmail,
  findUserByResetToken,
  updateUser,
} from "../services/user";
import { gerarToken } from "../middlewares/jwt";
import { signinSchema } from "../schema/signin";
import { ExtendedRequest } from "../types/extended-request";
import { sendPasswordResetEmail } from "../services/email";
import crypto from "crypto";
import { resetPasswordSchema } from "../schema/forgot";
import bcrypt from "bcrypt";
import { prisma } from "../lib/prisma";

export const signup: RequestHandler = async (req, res) => {
  const safeData = signupSchema.safeParse(req.body);

  // Verifica erros de validação
  if (!safeData.success) {
    console.log("Erros de validação:", safeData.error.flatten().fieldErrors);
    return res.status(400).json({
      error: "Erro de validação",
      details: safeData.error.flatten().fieldErrors, // Retorna detalhes de cada campo com erro
    });
  }

  // Verifica se o email já existe
  try {
    const hasEmail = await findUserByEmail(safeData.data.email);
    if (hasEmail) {
      return res.status(409).json({
        error: "Email já cadastrado",
        message:
          "Este email já está registrado. Por favor, use outro email ou faça login.",
      });
    }

    const newUser = await prisma.$transaction(async (tx) => {
      const hashPassword = await bcrypt.hash(safeData.data.senha, 10);
      const user = await tx.user.create({
        data: {
          nome: safeData.data.nome,
          telefone: safeData.data.telefone,
          email: safeData.data.email,
          senha: hashPassword,
        },
      });

      // O CADASTRO PUBLICO NAO CONCEDE PAPEL. NENHUM.
      //
      // Aqui existia um `if (safeData.data.admin)` que, com um booleano vindo
      // do corpo de uma rota sem token, criava um UserRole com o
      // SUPER_ADMIN_ROLE — exatamente o vinculo que o signinSuperAdmin
      // (authTenant.ts) exige. Quem mandasse {"admin": true} no cadastro de
      // cliente da vitrine saia super admin da plataforma.
      //
      // O mesmo bloco criava um ValoresFaturamento de mensalidade 99,90 e
      // implantacao 499,90: era um comeco de assinatura self-service para
      // dono de restaurante, misturado no cadastro do cliente que pede
      // hamburguer. Esse fluxo NAO foi recriado aqui de proposito — quem
      // vende a plataforma decide como um lojista assina e quem autoriza.
      // Ver o item de backlog no relatorio desta branch.
      return user;
    });

    // Gera o token JWT
    //
    // COM O `id` DENTRO. Aqui era `createJWT(email)`, que assinava so o
    // e-mail: o `verifyJWT` aceitava esse token (ele resolve o usuario pelo
    // e-mail), mas os controllers que filtravam por `decoded.id` recebiam
    // `undefined` — e `where: { userId: undefined }` no Prisma 5 sem
    // `strictUndefinedChecks` nao filtra nada. "Meus pedidos" do cliente
    // recem-cadastrado devolvia os pedidos de todo mundo.
    const token = gerarToken(newUser.email, newUser.id);

    return res.status(201).json({
      message: "Cadastro realizado com sucesso!",
      token,
      user: {
        nome: newUser.nome,
        email: newUser.email,
        telefone: newUser.telefone,
      },
    });
  } catch (error) {
    console.error("Erro ao criar usuário:", error);
    return res.status(500).json({
      error: "Erro no servidor",
      message:
        "Ocorreu um erro ao processar sua solicitação. Por favor, tente novamente mais tarde.",
    });
  }
};

export const signin: RequestHandler = async (req, res) => {
  const safeData = signinSchema.safeParse(req.body);
  if (!safeData.success) {
    // 400, e NAO 200 com um objeto.
    //
    // Antes isto respondia `res.json({ error: fieldErrors })` sem status: o
    // Express mandava 200, o axios da tela nao lancava, e o `catch` que
    // mostraria a mensagem nunca rodava. A tela entao seguia como se o login
    // tivesse dado certo, achava `token` indefinido e caia num erro
    // generico que nao dizia nada. Um e-mail digitado errado virava
    // "ocorreu um erro, tente novamente".
    //
    // O texto e o MESMO de senha errada, de proposito: dizer "este e-mail
    // nao existe" entrega a quem tenta adivinhar quais contas existem.
    return res.status(400).json({ error: "Dados inválidos" });
  }

  const user = await findUserByEmail(safeData.data.email);
  if (!user) {
    return res.status(401).json({ error: "Dados inválidos" });
  }

  const verifyPass = await bcrypt.compare(safeData.data.senha, user.senha); // Comparar a senha
  if (!verifyPass) {
    return res.status(401).json({ error: "Dados inválidos" });
  }

  const token = gerarToken(user.email, user.id);

  res.json({
    token,
    user: {
      nome: user.nome,
      email: user.email,
      telefone: user.telefone,
      id: user.id,
    },
  });
};

export const authenticateUser: RequestHandler = async (
  req: ExtendedRequest,
  res: Response
) => {
  const user = req.user;

  if (!user) {
    return res.status(401).json({ error: "Usuário não autenticado." });
  }

  const userTenant = await prisma.userTenant.findFirst({
    where: { userId: user.id },
    select: { cargo: true },
  });

  res.json({
    user: {
      nome: user.nome,
      email: user.email,
      telefone: user.telefone,
      id: user.id,
      cargo: userTenant?.cargo,
    },
  });
};

export const requestPasswordReset: RequestHandler = async (req, res) => {
  const { email, tenantSlug, img, main_color } = req.body;

  try {
    // Verifica se o usuário existe
    const user = await findUserByEmail(email);
    if (!user) {
      return res.status(404).json({
        error: "Email não encontrado",
        message: "Este email não está registrado em nossa base de dados.",
      });
    }

    // Gera um token de redefinição e define uma expiração
    const resetToken = crypto.randomBytes(32).toString("hex");
    const tokenExpiry = new Date(Date.now() + 3600000); // Expira em 1 hora

    // Atualiza o usuário com o token e a data de expiração
    await updateUser(user.id, { resetToken, tokenExpiry });

    // Envia o email com o link de redefinição de senha
    const resetLink = `${process.env.URL_APP}/${tenantSlug}/reset-password/${resetToken}`;
    await sendPasswordResetEmail(email, resetLink, tenantSlug, img, main_color);

    return res.status(200).json({
      message: "Verifique seu email para redefinir a senha.",
    });
  } catch (error) {
    console.error("Erro ao enviar email de recuperação:", error);
    return res.status(500).json({
      error: "Erro no servidor",
      message:
        "Ocorreu um erro ao processar sua solicitação. Tente novamente mais tarde.",
    });
  }
};

export const resetPassword: RequestHandler = async (req, res) => {
  const safeData = resetPasswordSchema.safeParse(req.body);

  // Verifica erros de validação
  if (!safeData.success) {
    return res.status(400).json({
      error: "Erro de validação",
      details: safeData.error.flatten().fieldErrors,
    });
  }

  const { token, newPassword } = safeData.data;

  try {
    // Busca o usuário pelo token de redefinição
    const user = await findUserByResetToken(token);
    if (!user || !user.tokenExpiry || user.tokenExpiry < new Date()) {
      return res.status(400).json({
        error: "Token inválido ou expirado",
        message: "O token fornecido é inválido ou já expirou.",
      });
    }

    // Atualiza a senha do usuário e remove o token
    const hashedPassword = await bcrypt.hash(newPassword, 10); // 10 salt rounds
    await updateUser(user.id, {
      senha: hashedPassword,
      resetToken: null,
      tokenExpiry: null,
    });

    return res.status(200).json({
      message: "Senha redefinida com sucesso!",
    });
  } catch (error) {
    console.error("Erro ao redefinir senha:", error);
    return res.status(500).json({
      error: "Erro no servidor",
      message:
        "Ocorreu um erro ao processar sua solicitação. Tente novamente mais tarde.",
    });
  }
};
