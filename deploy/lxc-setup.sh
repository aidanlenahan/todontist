#!/usr/bin/env bash
# One-time setup INSIDE the Ubuntu 24.04 LXC (run as root). Idempotent.
# The container must be created with: features nesting=1,keyctl=1  (see docs/self-hosting.md)
set -euo pipefail

APP_DIR=/srv/todontist

if [[ $EUID -ne 0 ]]; then echo "run as root" >&2; exit 1; fi

echo "==> Base packages and automatic security updates"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg git sqlite3 unattended-upgrades
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "==> Docker Engine + Compose plugin (official repo)"
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker

echo "==> Docker log rotation"
mkdir -p /etc/docker
if [[ ! -f /etc/docker/daemon.json ]]; then
  cat > /etc/docker/daemon.json <<'JSON'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
JSON
  systemctl restart docker
fi

echo "==> Sanity check"
docker run --rm hello-world >/dev/null && echo "Docker works inside the LXC."

cat <<EOF

Next (see docs/self-hosting.md):
  git clone <your repo> $APP_DIR
  cd $APP_DIR/deploy && cp .env.example .env && nano .env
  mkdir -p data && chown 1000:1000 data     # the app runs as uid 1000 inside its container
  docker compose up -d --build
EOF
