#!/bin/bash
# اجرای مهاجرت‌های واقعی مخزن + دادهٔ ساختگی، و بالا آوردن GoTrue/PostgREST
set -euo pipefail
ROOT="${1:-/home/user/stack}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
PGPORT="${FINORA_LOCAL_PG_PORT:-5433}"
JWT_SECRET="${FINORA_LOCAL_JWT_SECRET:-finora-local-test-secret-fixed-value-000000}"

cat > gotrue.env <<ENV
GOTRUE_API_HOST=127.0.0.1
PORT=9999
GOTRUE_DB_DRIVER=postgres
DATABASE_URL='postgres://postgres:postgres@127.0.0.1:$PGPORT/postgres?search_path=auth,public,extensions'
GOTRUE_SITE_URL=http://127.0.0.1:4173/index.html
GOTRUE_JWT_SECRET=$JWT_SECRET
GOTRUE_JWT_EXP=3600
GOTRUE_JWT_AUD=authenticated
GOTRUE_DISABLE_SIGNUP=false
GOTRUE_MAILER_AUTOCONFIRM=true
GOTRUE_LOG_LEVEL=error
GOTRUE_DB_NAMESPACE=auth
API_EXTERNAL_URL=http://127.0.0.1:9999
ENV

cat > pgrst.conf <<CONF
db-uri = "postgres://authenticator:postgres@127.0.0.1:$PGPORT/postgres"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$JWT_SECRET"
server-host = "127.0.0.1"
server-port = 3000
db-extra-search-path = "public,auth,extensions"
CONF

RUN="$ROOT/node_modules"
[ -d "$RUN" ] || { mkdir -p "$RUN"; cp -r /home/user/stack/node_modules/{pg,pg-*,postgres-*,pgpass,split2,xtend} "$RUN"/ 2>/dev/null || true; }
NODE_PATH="$RUN" node "$REPO/scripts/local-stack/migrate.mjs" "$ROOT" "$REPO" base   # نقش‌ها و اسکیماها
set -a; . ./gotrue.env; set +a
./auth migrate > gotrue-migrate.log 2>&1 || true                       # اسکیمای auth توسط خود GoTrue
NODE_PATH="$RUN" node "$REPO/scripts/local-stack/migrate.mjs" "$ROOT" "$REPO" product  # هر ۱۰۶ مهاجرت محصول
NODE_PATH="$RUN" node "$REPO/scripts/local-stack/seed.mjs" "$ROOT"
pgrep -f "auth serve" >/dev/null || { nohup ./auth serve >>gotrue.log 2>&1 & sleep 3; }
pgrep -f "postgrest pgrst.conf" >/dev/null || { nohup ./postgrest pgrst.conf >>pgrst.log 2>&1 & sleep 2; }
echo "آماده: ENV_EMAIL=owner.test@finora.local  ENV_PASSWORD در $ROOT/.env.local"
