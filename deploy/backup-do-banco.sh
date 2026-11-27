#!/usr/bin/env bash
# ==============================================================================
# Copia do banco, para rodar todo dia pelo cron.
#
#   0 3 * * * /opt/bevon/Sistema-Delivery-backend/deploy/backup-do-banco.sh
#
# O dump sai COMPRIMIDO e com a data no nome. Guardar so a ultima copia e o
# mesmo que nao guardar nenhuma: dado apagado por engano costuma ser percebido
# dias depois, quando a unica copia ja foi por cima do bom.
# ==============================================================================
set -euo pipefail

DESTINO=${DESTINO:-/var/backups/bevon}
DIAS_PARA_GUARDAR=${DIAS_PARA_GUARDAR:-14}
PROJETO=${PROJETO:-/opt/bevon/Sistema-Delivery-backend}

cd "$PROJETO"
# O .env e a fonte do nome do banco e do usuario: um lugar so para mudar.
set -a; source ./.env; set +a

mkdir -p "$DESTINO"
arquivo="$DESTINO/bevon-$(date +%Y-%m-%d-%H%M).sql.gz"

# `pg_dump` roda DENTRO do container: o Postgres nao esta publicado na VPS, e
# e assim que deve continuar.
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" | gzip > "$arquivo"

# Dump que nasceu vazio e pior que dump nenhum, porque parece backup.
if [ ! -s "$arquivo" ]; then
  echo "backup vazio, abortando: $arquivo" >&2
  rm -f "$arquivo"
  exit 1
fi

find "$DESTINO" -name 'bevon-*.sql.gz' -mtime +"$DIAS_PARA_GUARDAR" -delete

echo "ok: $arquivo ($(du -h "$arquivo" | cut -f1))"
