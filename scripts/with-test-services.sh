#!/usr/bin/env bash
# Runs a command against throwaway PostgreSQL, Redis and document service processes, then removes them.
# PYTHON must have services/ai/requirements.txt installed.
set -euo pipefail
PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | tail -1)}
D=$(mktemp -d); export AIPORT=${TEST_AIPORT:-58000} PGPORT=${TEST_PGPORT:-55432} RPORT=${TEST_REDISPORT:-56379}
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
[ "$(id -u)" = 0 ] && chown postgres "$D"
AIPID=
stop() { [ -n "$AIPID" ] && kill "$AIPID" 2>/dev/null || true; as_pg "$PGBIN/pg_ctl" -D "$D/pg" -m immediate stop >/dev/null 2>&1 || true; redis-cli -p "$RPORT" shutdown nosave >/dev/null 2>&1 || true; rm -rf "$D"; }
trap stop EXIT
as_pg "$PGBIN/initdb" -D "$D/pg" -U owner -A trust >/dev/null
as_pg "$PGBIN/pg_ctl" -D "$D/pg" -w -l "$D/pg.log" -o "-p $PGPORT -k $D -c fsync=off" start >/dev/null
redis-server --port "$RPORT" --save "" --daemonize yes >/dev/null
export AI_SERVICE_URL=http://127.0.0.1:$AIPORT AI_SERVICE_TOKEN=test-token-123456789
(cd services/ai && PYTHONPATH=. exec ${PYTHON:-python3} tests/serve.py "$AIPORT") & AIPID=$!
for _ in $(seq 60); do curl -sf --noproxy 127.0.0.1 "$AI_SERVICE_URL/health" >/dev/null && break; sleep 0.25; done
H=127.0.0.1:$PGPORT/postgres
export DATABASE_URL_OWNER=postgres://owner@$H DATABASE_URL_APP=postgres://agentops_app:t@$H DATABASE_URL_AUTH=postgres://agentops_auth:t@$H DATABASE_URL_WORKER=postgres://agentops_worker:t@$H DATABASE_URL_RUNTIME=postgres://agentops_runtime:t@$H
export DB_APP_PASSWORD=t DB_AUTH_PASSWORD=t DB_WORKER_PASSWORD=t DB_RUNTIME_PASSWORD=t DOMAIN_CONFIG_TOKEN=test-config-token-1 SECRETS_KEY=$(head -c 32 /dev/zero | base64) REDIS_URL=redis://127.0.0.1:$RPORT
pnpm -s migrate
ADMIN_EMAIL=root@example.com ADMIN_NAME="Root Admin" ADMIN_PASSWORD=correct-horse-battery pnpm -s create-admin
"$@"
