#!/usr/bin/env bash
# End-to-end tests: starts a throwaway server (its own temporary data folder, port 3100) from the
# current build, runs the Playwright suite in Docker against it, then stops that server.
#
#   e2e/run.sh                 build first, run everything
#   e2e/run.sh --no-build      reuse the current build
#   e2e/run.sh -g "board"      extra args go to `playwright test`
#   e2e/run.sh --project perf  the 10,000-task speed test (only when asked; needs a quiet machine)
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
port="${E2E_PORT:-3100}"
build=1
if [[ "${1:-}" == --no-build ]]; then build=0; shift; fi

if (( build )); then (cd "$root" && pnpm build >/dev/null); fi

data="$(mktemp -d "${TMPDIR:-/tmp}/todontist-e2e-XXXXXX")"
(
  cd "$root/apps/server"
  DATA_DIR="$data" PORT="$port" HOST=127.0.0.1 AUTH_MODE=dev STATIC_DIR="$root/apps/web/dist" SITE_DIR="$root/apps/site/public" LOG_LEVEL=warn \
    exec node dist/index.js
) >"$data/server.log" 2>&1 &
server=$!
cleanup() { kill "$server" 2>/dev/null || true; }
trap cleanup EXIT

for _ in $(seq 1 50); do
  curl -fs "http://127.0.0.1:$port/healthz" >/dev/null && break
  sleep 0.2
done

# Without --project: the functional suites only.
projects=(--project desktop --project mobile --project mobile-webkit)
for a in "$@"; do [[ "$a" == --project* ]] && projects=(); done

status=0
docker run --rm --network host --ipc host \
  -v "$root:$root" -w "$root/e2e" \
  -e E2E_BASE_URL="http://127.0.0.1:$port" -e CI="${CI:-}" \
  mcr.microsoft.com/playwright:v1.49.1-noble \
  npx playwright test "$@" "${projects[@]}" || status=$?

if (( status )); then
  echo "Server log: $data/server.log"
  echo "Report: npx playwright show-report $root/e2e/playwright-report (traces in e2e/test-results)"
fi
exit $status
