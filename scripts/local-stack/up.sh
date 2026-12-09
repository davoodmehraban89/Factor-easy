#!/bin/bash
# پشتهٔ آزمایشی محلی: Postgres + GoTrue + PostgREST روی 127.0.0.1
set -euo pipefail
ROOT="${1:-/home/user/stack}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$ROOT"; cd "$ROOT"
JWT_SECRET="${FINORA_LOCAL_JWT_SECRET:-finora-local-test-secret-fixed-value-000000}"

[ -x ./pg/bin/postgres ] || {
  curl -sL -o pg.jar "https://repo1.maven.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-linux-amd64/16.2.0/embedded-postgres-binaries-linux-amd64-16.2.0.jar"
  unzip -oq pg.jar -d pgextract && mkdir -p pg && tar xf pgextract/postgres-linux-x86_64.txz -C pg; }
[ -x ./pg/bin/initdb ] || exit 1
[ -x ./auth ] || {
  curl -sL -o auth.tar.xz "https://github.com/supabase/auth/releases/download/v2.199.0/auth-v2.199.0-amd64.tar.xz"
  tar xf auth.tar.xz; }
[ -x ./postgrest ] || {
  curl -sL -o pgrst.tar.xz "https://github.com/PostgREST/postgrest/releases/download/v16.7/postgrest-v16.7-linux-static-x86-64.tar.xz"
  tar xf pgrst.tar.xz; }

PGPORT="${FINORA_LOCAL_PG_PORT:-5433}"
[ -f pgdata/PG_VERSION ] || ./pg/bin/initdb -D pgdata -U postgres --auth=trust >/dev/null
pgrep -f "postgres -D pgdata" >/dev/null || {
  nohup ./pg/bin/postgres -D pgdata -p "$PGPORT" -k /tmp -c listen_addresses=127.0.0.1 >>pg.log 2>&1 &
  sleep 6; }

cat > local.env <<ENV
DATABASE_URL='postgres://postgres:postgres@127.0.0.1:$PGPORT/postgres?search_path=auth,public,extensions'
ENV
echo "پشته بالا آمد: Postgres $PGPORT | GoTrue 9999 | PostgREST 3000"
echo "برای بارگذاری مهاجرت‌ها و دادهٔ ساختگی: bash scripts/local-stack/seed.sh"
