#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu droplet (run as root): Docker, a firewall that allows only
# remote login (22) and the web (80, 443), automatic security updates, Docker log limits, a 2 GB swap
# file as a safety net, and the protected settings file /etc/dailynews/app.env.
#   sudo bash deploy/setup-server.sh
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Run as root: sudo bash deploy/setup-server.sh"; exit 1; fi
HERE="$(cd "$(dirname "$0")" && pwd)"

echo "== Packages and automatic security updates"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl ufw unattended-upgrades
dpkg-reconfigure -f noninteractive unattended-upgrades
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF

echo "== Docker"
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
mkdir -p /etc/docker
cat >/etc/docker/daemon.json <<'CONF'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "5" } }
CONF
systemctl enable docker
systemctl restart docker

echo "== Firewall: only 22, 80 and 443"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

echo "== 2 GB swap file"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== Settings file"
mkdir -p /etc/dailynews
if [ ! -f /etc/dailynews/app.env ]; then
  cp "$HERE/app.env.example" /etc/dailynews/app.env
  echo "Created /etc/dailynews/app.env: edit it now (nano /etc/dailynews/app.env)."
fi
chmod 600 /etc/dailynews/app.env

echo
echo "Done. Next:"
echo "  1. Point your domain's A record at this droplet's address and wait until it resolves."
echo "  2. Fill in /etc/dailynews/app.env (DOMAIN, ACME_EMAIL, optionally DASHBOARD_PASSWORD, ...)."
echo "  3. docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml up -d --build"
echo "Also add the same rules (22, 80, 443 in; all out) as a DigitalOcean Cloud Firewall for this droplet."
