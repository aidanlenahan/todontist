#!/usr/bin/env bash
# Build and start the checked-out commit as a versioned image.
#
#   ./release.sh              build + start (version = git describe, e.g. 1a2b3c4 or v1.2.0)
#   ./release.sh rollback     list the kept versions
#   ./release.sh rollback V   start version V again (data stays as it is: see docs/self-hosting.md)
#
# The image is tagged todontist:<version> and todontist:local (what a plain
# `docker compose up -d` uses). The newest 5 versions are kept for rollback. The server backs up
# the database by itself before a new version changes its structure.
set -euo pipefail
cd "$(dirname "$0")"

keep=5

if [[ "${1:-}" == rollback ]]; then
  if [[ -z "${2:-}" ]]; then
    echo "Kept versions (newest first):"
    docker image ls todontist --format '{{.Tag}}\t{{.CreatedSince}}' | grep -v '^local' || true
    exit 0
  fi
  docker image inspect "todontist:$2" >/dev/null
  docker tag "todontist:$2" todontist:local
  if docker image inspect "todontist-mcp:$2" >/dev/null 2>&1; then docker tag "todontist-mcp:$2" todontist-mcp:local; fi
  APP_VERSION="$2" docker compose up -d --no-build
  echo "Rolled back to $2"
  exit 0
fi

version=$(git -C .. describe --tags --always --dirty)
export APP_VERSION="$version"
TODONTIST_IMAGE="todontist:$version" docker compose build app
docker tag "todontist:$version" todontist:local
TODONTIST_MCP_IMAGE="todontist-mcp:$version" docker compose build mcp
docker tag "todontist-mcp:$version" todontist-mcp:local
docker compose up -d --no-build
echo "Running $version"

# Keep the newest $keep versioned images (and whatever is running).
docker image ls todontist --format '{{.Tag}}' | grep -v '^local$' | tail -n +$((keep + 1)) |
  while read -r old; do
    docker image rm "todontist:$old" >/dev/null 2>&1 || true
    docker image rm "todontist-mcp:$old" >/dev/null 2>&1 || true
  done
