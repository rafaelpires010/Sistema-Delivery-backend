# Backend e banco na VPS

O que roda no servidor: **o backend e o Postgres**. Painel e loja continuam
onde estao.

## O que NAO atravessa

**A impressao.** O backend monta a nota e a envia para a impressora por IP da
rede local (`192.168.x.x:9100`) ou por compartilhamento do Windows
(`\PC-COZINHA\EPSON`). Os dois sao enderecos da rede da loja, e a VPS nao os
alcanca — da internet, aquele IP nao existe. Enquanto o agente local da loja
nao existir, imprimir pela VPS nao funciona.

## Antes de comecar

1. **DNS**: um registro A de `api.bevon.com.br` apontando para o IP da VPS.
   O certbot so emite o certificado depois que isso propagar.
2. **Portas**: 22, 80 e 443 abertas. Mais nenhuma — o Postgres fica fechado,
   acessivel so pela rede interna do Docker.

## Instalacao, uma vez

```bash
# Docker
curl -fsSL https://get.docker.com | sh

# nginx e certbot
apt update && apt install -y nginx certbot python3-certbot-nginx

# Firewall
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw --force enable

# Codigo
mkdir -p /opt/bevon && cd /opt/bevon
git clone https://github.com/rafaelpires010/Sistema-Delivery-backend.git
cd Sistema-Delivery-backend

# Configuracao
cp .env.producao.example .env
nano .env            # preencher senha do banco, segredos, S3, iFood

# nginx
cp deploy/nginx/api.conf /etc/nginx/sites-available/api.conf
sed -i 's/DOMINIO_DA_API/api.bevon.com.br/' /etc/nginx/sites-available/api.conf
ln -s /etc/nginx/sites-available/api.conf /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx

# Certificado (e a renovacao automatica junto)
certbot --nginx -d api.bevon.com.br

# Subir
docker compose -f docker-compose.prod.yml up -d --build
```

O primeiro acesso ao painel precisa de um usuario: `docker compose -f
docker-compose.prod.yml run --rm migracao npm run seed`, com as variaveis
`SEED_ADMIN_*` preenchidas no `.env`.

## Atualizar depois de um push

```bash
cd /opt/bevon/Sistema-Delivery-backend
git pull
docker compose -f docker-compose.prod.yml up -d --build
```

As migracoes rodam sozinhas: o servico `migracao` aplica tudo e so entao a
`api` sobe. Codigo novo nunca encontra schema velho.

## Backup

```bash
crontab -e
# 0 3 * * * /opt/bevon/Sistema-Delivery-backend/deploy/backup-do-banco.sh
```

Guarda 14 dias em `/var/backups/bevon`. Restaurar:

```bash
gunzip -c /var/backups/bevon/bevon-2026-11-27-0300.sql.gz | \
  docker compose -f docker-compose.prod.yml exec -T postgres \
  psql -U bevon -d bevon
```

**Copia que nunca foi restaurada nao e backup, e esperanca.** Teste uma vez.

## Olhar o que esta acontecendo

```bash
docker compose -f docker-compose.prod.yml logs -f api   # backend
docker compose -f docker-compose.prod.yml ps            # o que esta de pe
curl -s https://api.bevon.com.br/health                 # {"ok":true}
```

## Duas regras que o arquivo nao impoe sozinho

- **Uma instancia so da api.** O worker do iFood vive dentro do processo; dois
  processos no mesmo polling disputam a mesma fila de eventos e um deles
  confirma o evento que o outro ainda nao gravou. Sem `replicas`, sem PM2 em
  modo cluster.
- **O `.env` do servidor nao e o do seu computador.** Segredo de producao se
  gera no servidor e nao volta para lugar nenhum.
