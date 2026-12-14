import "dotenv/config";
import bcrypt from "bcrypt";
import { prisma } from "./lib/prisma";

// Seed idempotente: cria a role de super admin e o usuario admin inicial.
//
// Este e o UNICO caminho que concede o SUPER_ADMIN_ROLE. O POST /signup
// aceitava `admin: true` no corpo e fazia o mesmo vinculo sem token nenhum;
// esse ramo foi removido. Promover alguem a super admin agora exige acesso
// ao banco, que e o nivel de autorizacao que a coisa sempre mereceu.
//
// Rodar com: npx prisma db seed

const ADMIN_ROLE_CODE = process.env.SUPER_ADMIN_ROLE;

const ADMIN_NOME = process.env.SEED_ADMIN_NOME ?? "Super Admin";
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? "admin@bevon.com.br";
const ADMIN_SENHA = process.env.SEED_ADMIN_SENHA ?? "admin123";
const ADMIN_TELEFONE = process.env.SEED_ADMIN_TELEFONE ?? "11999999999";

async function main() {
  if (!ADMIN_ROLE_CODE) {
    throw new Error(
      "SUPER_ADMIN_ROLE nao definida no .env. O codigo de auth compara esse valor " +
        "contra Roles.codigo, entao o seed precisa dele para criar a role correta."
    );
  }

  // 1) Role de super admin.
  // Precisa existir antes do UserRole: UserRole.codigo tem FK para Roles.codigo.
  const role = await prisma.roles.upsert({
    where: { codigo: ADMIN_ROLE_CODE },
    update: { role: "Super administrador da plataforma" },
    create: {
      codigo: ADMIN_ROLE_CODE,
      role: "Super administrador da plataforma",
    },
  });
  console.log(`  role   -> ${role.codigo} (id ${role.id})`);

  // 2) Usuario admin. A senha e re-hasheada em todo run para o seed ser
  // sempre confiavel em ambiente local.
  const senhaHash = await bcrypt.hash(ADMIN_SENHA, 10);

  const user = await prisma.user.upsert({
    where: { email: ADMIN_EMAIL },
    update: {
      nome: ADMIN_NOME,
      telefone: ADMIN_TELEFONE,
      senha: senhaHash,
    },
    create: {
      nome: ADMIN_NOME,
      email: ADMIN_EMAIL,
      telefone: ADMIN_TELEFONE,
      senha: senhaHash,
    },
  });
  console.log(`  user   -> ${user.email} (id ${user.id})`);

  // 3) Vinculo user <-> role. E isso que signinSuperAdmin verifica
  // (src/controllers/authTenant.ts): userRole com role.codigo === SUPER_ADMIN_ROLE.
  await prisma.userRole.upsert({
    where: { userId_codigo: { userId: user.id, codigo: role.codigo } },
    update: {},
    create: { userId: user.id, codigo: role.codigo },
  });
  console.log(`  vinculo -> userRole(${user.id}, ${role.codigo})`);

  // 4) ValoresFaturamento. O ramo removido do signup criava esse registro
  // junto com a role; as rotas /super-admin/faturamento/:userId leem dele.
  const faturamento = await prisma.valoresFaturamento.upsert({
    where: { userId: user.id },
    update: {},
    create: {
      valorMensalidade: 99.9,
      valorImplantacao: 499.9,
      user: { connect: { id: user.id } },
    },
  });
  console.log(
    `  faturamento -> mensalidade ${faturamento.valorMensalidade} / implantacao ${faturamento.valorImplantacao}`
  );
}

main()
  .then(async () => {
    console.log("\nSeed concluido.");
    console.log(`  login: POST /super-admin/signin`);
    console.log(`  email: ${ADMIN_EMAIL}`);
    console.log(`  senha: ${ADMIN_SENHA}`);
    await prisma.$disconnect();
  })
  .catch(async (e) => {
    console.error("\nSeed falhou:", e instanceof Error ? e.message : e);
    await prisma.$disconnect();
    process.exit(1);
  });
