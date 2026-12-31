#!/usr/bin/env bash
# Restores a backup into a NEW database next to the live one, so nothing is overwritten.
# Usage: scripts/restore.sh backups/nexagent-....dump
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f "${1:-}" ] || { echo "Usage: scripts/restore.sh backups/FILE.dump"; exit 1; }
DB="restore_$(date -u +%Y%m%d%H%M%S)"
docker compose exec -T postgres createdb -U owner "$DB"
docker compose exec -T postgres pg_restore -U owner -d "$DB" --exit-on-error < "$1"
docker compose exec -T postgres psql -U owner -d "$DB" -c "select (select count(*) from organizations) accounts, (select count(*) from users) users, (select max(created_at) from audit_logs) last_activity"
echo "Restored into $DB. docs/DEPLOYMENT.md explains how to switch to it."
