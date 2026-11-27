import multer from "multer";
import { S3Client } from "@aws-sdk/client-s3";
import multerS3 from "multer-s3";
import { Request } from "express";
import { montarChaveDaImagem } from "../lib/chaveImagem";

const s3Client = new S3Client({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

// tenantSlug e opcional: a rota de criacao de loja roda antes de a loja
// existir, entao nao tem :tenantSlug na URL.
interface CustomRequest extends Request {
  params: {
    tenantSlug?: string;
  };
}

const upload = multer({
  storage: multerS3({
    s3: s3Client,
    bucket: process.env.S3_BUCKET_NAME!,
    // Sem isto o multer-s3 grava tudo como application/octet-stream, e ai o
    // navegador baixa a imagem em vez de exibir e o iFood recusa o envio dela
    // para o catalogo. Vale so para uploads novos: o que ja esta no bucket
    // continua com o tipo antigo, e por isso o envio ao iFood tambem infere o
    // tipo pela extensao.
    contentType: multerS3.AUTO_CONTENT_TYPE,
    //acl: "public-read",
    metadata: (req, file, cb) => {
      cb(null, { fieldName: file.fieldname });
    },
    key: (req: CustomRequest, file, cb) => {
      // A montagem da chave vive em lib/chaveImagem para poder ser testada:
      // aqui dentro, nenhum teste alcancava — e ela tinha dois defeitos que so
      // apareceriam em producao (a palavra "undefined" na chave quando nao ha
      // slug, e o originalname podendo escapar da pasta da loja).
      //
      // O slug do corpo cobre a criacao de loja, que nao o tem na rota. Vem
      // depois do params porque o multer so popula req.body com os campos de
      // texto que chegaram ANTES do arquivo no formulario — quando nao chegam,
      // o fallback nomeado do montador entra.
      const slug = req.params.tenantSlug ?? (req.body as any)?.slug;
      cb(null, montarChaveDaImagem(slug, file.originalname, Date.now()));
    },
  }),
});

export default upload;
