#!/usr/bin/env bash
# Restore drill: proves a backup really restores, without touching the live app.
# Starts a throwaway copy of the current image on a spare port with the backup as its database,
# checks it opens (upgrading it if needed) and serves the tasks over the API, then removes it.
#
#   ./restore-drill.sh                 newest backup in data/backups
#   ./restore-drill.sh path/to/x.db    a specific backup
set -euo pipefail
cd "$(dirname "$0")"

backup="${1:-$(ls -t data/backups/*.db 2>/dev/null | head -1)}"
[[ -n "$backup" && -f "$backup" ]] || { echo "No backup found" >&2; exit 1; }
port="${DRILL_PORT:-3199}"
work="$(mktemp -d "${TMPDIR:-/tmp}/todontist-drill-XXXXXX")"
name="todontist-drill-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

cp "$backup" "$work/todontist.db"
chown -R 1000:1000 "$work"
expected=$(docker run --rm -v "$work:/d" --entrypoint node todontist:local -e "
  const db = new (require('better-sqlite3'))('/d/todontist.db', { readonly: true });
  console.log(db.prepare('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND checked = 0').get().n);")

echo "Backup:   $backup ($(du -h "$backup" | cut -f1), $expected open tasks)"
docker run -d --name "$name" -p "127.0.0.1:$port:3000" -v "$work:/data" \
  -e NODE_ENV=development -e AUTH_MODE=dev -e LOG_LEVEL=warn \
  todontist:local >/dev/null

for _ in $(seq 1 60); do
  curl -fs "http://127.0.0.1:$port/healthz" >/dev/null && break
  sleep 0.5
done
got=$(curl -fs -X POST "http://127.0.0.1:$port/api/v1/sync" -H 'content-type: application/json' \
  -d '{"syncToken":"*","commands":[]}' | node -e "
  let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);console.log(r.tasks.filter(t=>!t.checked&&!t.deletedAt).length)})") || {
  echo "FAILED: the restored app didn't answer. Its log:" >&2; docker logs "$name" 2>&1 | tail -20 >&2; exit 1; }

echo "Restored: the app served $got open tasks"
if [[ "$got" -le "$expected" && "$got" -ge $((expected * 9 / 10)) ]]; then
  echo "OK: backup restores"   # (tasks in archived projects aren't part of a sync)
else
  echo "FAILED: expected about $expected" >&2; exit 1
fi
