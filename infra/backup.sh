#!/bin/bash
# One dump at start and then daily. Each is read back in full before it counts as a backup.
set -uo pipefail
umask 077
once() {
  local f="/backups/nexagent-$(date -u +%Y%m%dT%H%M%SZ).dump"
  if pg_dump -Fc -f "$f.part" && pg_restore -f /dev/null "$f.part"; then
    mv "$f.part" "$f"; echo "{\"level\":\"info\",\"msg\":\"backup ok\",\"file\":\"$f\"}"
    find /backups -name 'nexagent-*.dump' -mtime "+${BACKUP_KEEP_DAYS:-14}" -delete
  else rm -f "$f.part"; echo '{"level":"error","msg":"backup FAILED"}'; return 1; fi
}
if [ "${1:-}" = once ]; then once; exit $?; fi
while true; do if once; then sleep 86400; else sleep 900; fi; done
