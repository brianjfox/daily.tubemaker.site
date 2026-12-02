#!/usr/bin/env bash
# Installs (or updates) Daily AI News on a server you can log in to as root.
#
#   ./install.sh <deploy-host> [--take-over]
#
# What it does on the server:
#   - installs Bun in /usr/local/bin (the version on this machine, when Bun is installed here)
#   - copies this folder to /opt/dailynews/releases/<time> and points /opt/dailynews/current at it
#   - keeps the app's data in /var/lib/dailynews, which releases never touch
#   - runs the app as the "dailynews" user under systemd (dailynews.service) on port 80, with the
#     right to open ports 80 and 443, so HTTPS can be set up from the dashboard's Server page
#   - reads optional settings from /etc/dailynews/app.env (created empty on first install)
#   - goes back to the release before when the new one does not answer its health check
#
# --take-over  When another program already holds port 80 (for example a copy of the app started
#              some other way), stop it, copy its data folder when this install has no data yet, and
#              keep the settings it was started with (such as SECRET_KEY) in the settings file.
#              Without the flag the script changes nothing and says what holds the port.
#
# Environment:
#   SSH_OPTS     extra ssh options, for example SSH_OPTS="-p 2222 -i ~/.ssh/deploy_key"
#   BUN_VERSION  the Bun version to install, for example 1.4.2 (default: this machine's, else latest)
set -euo pipefail

usage() {
  sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

HOST=""
TAKE_OVER=0
for arg in "$@"; do
  case "$arg" in
    --take-over) TAKE_OVER=1 ;;
    -h | --help) usage 0 ;;
    -*) echo "Unknown option: $arg" >&2; usage 2 >&2 ;;
    *) if [ -n "$HOST" ]; then echo "Give one deploy host." >&2; exit 2; fi; HOST="$arg" ;;
  esac
done
[ -n "$HOST" ] || usage 2 >&2

HERE="$(cd "$(dirname "$0")" && pwd)"
TARGET="root@$HOST"
if [ -z "${BUN_VERSION:-}" ] && command -v bun >/dev/null 2>&1; then BUN_VERSION="$(bun --version)"; fi
BUN_VERSION="${BUN_VERSION:-}"

# One shared connection, so a password or passphrase is asked for once.
CTL="$(mktemp -d /tmp/dn.XXXXXX)"
# shellcheck disable=SC2206  # SSH_OPTS is split into words on purpose
SSH=(ssh -o ControlMaster=auto -o "ControlPath=$CTL/%C" -o ControlPersist=120 ${SSH_OPTS:-})
cleanup() {
  "${SSH[@]}" -O exit "$TARGET" >/dev/null 2>&1 || true
  rm -rf "$CTL"
}
trap cleanup EXIT

echo "== Copying the app to $TARGET"
# shellcheck disable=SC2016  # the quoted command is expanded on the server
REMOTE_TMP="$(
  COPYFILE_DISABLE=1 tar -C "$HERE" --no-xattrs -czf - \
    --exclude=./node_modules --exclude=./.git --exclude=./data --exclude=./dist \
    --exclude=./.scratch --exclude=./proof-output --exclude='./.env' --exclude='./.env.*' . |
    "${SSH[@]}" "$TARGET" 'd=$(mktemp -d /tmp/dailynews.XXXXXX) && cat >"$d/app.tgz" && echo "$d"'
)"
case "$REMOTE_TMP" in
  /tmp/dailynews.*) ;;
  *) echo "The copy to the server failed." >&2; exit 1 ;;
esac

"${SSH[@]}" "$TARGET" "bash -s -- '$REMOTE_TMP' '$TAKE_OVER' '$BUN_VERSION' '$HOST'" <<'REMOTE'
set -euo pipefail
TMP="$1"; TAKE_OVER="$2"; BUN_VERSION="$3"; HOST="$4"
BASE=/opt/dailynews
DATA=/var/lib/dailynews
ENV_FILE=/etc/dailynews/app.env
UNIT=dailynews.service
RUN_AS=dailynews
PORT=80
BUN=/usr/local/bin/bun
trap 'rm -rf "$TMP"' EXIT

[ "$(id -u)" -eq 0 ] || { echo "This must run as root on the server." >&2; exit 1; }
command -v systemctl >/dev/null || { echo "This server has no systemd; the script needs it." >&2; exit 1; }

echo "== Packages"
missing=""
for tool in curl unzip tar ss; do command -v "$tool" >/dev/null || missing="$missing $tool"; done
if [ -n "$missing" ]; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl unzip tar iproute2
fi

# Who holds the app's port now? Nothing, this service (an update), or another program.
port_pid() { ss -H -ltnp "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true; }
unit_of() { ps -o unit= -p "$1" 2>/dev/null | tr -d ' ' || true; }
OLD_PID="$(port_pid)"
OLD_UNIT=""; OLD_DATA=""; OLD_SETTINGS=""
if [ -n "$OLD_PID" ]; then OLD_UNIT="$(unit_of "$OLD_PID")"; fi
if [ -n "$OLD_PID" ] && [ "$OLD_UNIT" != "$UNIT" ]; then
  OLD_CWD="$(readlink "/proc/$OLD_PID/cwd" || true)"
  OLD_CMD="$(tr '\0' ' ' <"/proc/$OLD_PID/cmdline" || true)"
  OLD_DATA="$(tr '\0' '\n' <"/proc/$OLD_PID/environ" | sed -n 's/^DATA_DIR=//p' | head -1 || true)"
  OLD_SETTINGS="$(tr '\0' '\n' <"/proc/$OLD_PID/environ" | grep -E '^(SECRET_KEY|DASHBOARD_PASSWORD|DOMAIN|PUBLIC_URL|SMTP_URL|MAIL_FROM|SPACES_[A-Z]+|COMPOSE_CONCURRENCY)=.' || true)"
  OLD_DATA="${OLD_DATA:-./data}"
  case "$OLD_DATA" in /*) ;; *) OLD_DATA="$OLD_CWD/${OLD_DATA#./}" ;; esac
  echo "Port $PORT is held by another program:"
  echo "  process $OLD_PID: $OLD_CMD"
  echo "  started from: $OLD_CWD"
  echo "  systemd unit: ${OLD_UNIT:--}"
  echo "  data folder:  $OLD_DATA"
  if [ "$TAKE_OVER" != 1 ]; then
    echo "Nothing was changed. Run again with --take-over to stop it and move its data to $DATA." >&2
    exit 3
  fi
fi

echo "== Bun"
want="${BUN_VERSION:-}"
have=""
if [ -x "$BUN" ]; then have="$("$BUN" --version)"; fi
if [ -z "$have" ] || { [ -n "$want" ] && [ "$have" != "$want" ]; }; then
  curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash -s ${want:+"bun-v$want"}
fi
echo "Bun $("$BUN" --version)"

echo "== The app's user, folders and settings file"
id "$RUN_AS" >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin "$RUN_AS"
mkdir -p "$BASE/releases" "$DATA" /etc/dailynews
if [ ! -f "$ENV_FILE" ]; then
  cat >"$ENV_FILE" <<'CONF'
# Optional settings for Daily AI News, one NAME=value per line (the README lists them all).
# Nothing here is required: the dashboard password is set on the first visit, and the domain and
# HTTPS on the Server page. After a change: systemctl restart dailynews
# DASHBOARD_PASSWORD=
# SECRET_KEY=
# SMTP_URL=smtps://user:password@smtp.example.com:465
# MAIL_FROM=Daily News <news@example.com>
# SPACES_BUCKET=
# SPACES_ENDPOINT=https://nyc3.digitaloceanspaces.com
# SPACES_REGION=nyc3
# SPACES_KEY=
# SPACES_SECRET=
CONF
fi
chmod 600 "$ENV_FILE"

echo "== New release"
REL="$BASE/releases/$(date -u +%Y%m%d-%H%M%S)"
PREV="$(readlink "$BASE/current" 2>/dev/null || true)"
mkdir -p "$REL"
tar -xzf "$TMP/app.tgz" -C "$REL"
if ! (cd "$REL" && "$BUN" install --frozen-lockfile && "$BUN" run build); then
  rm -rf "$REL"
  echo "The install or build failed; the server was left as it was." >&2
  exit 1
fi
chown -R root:root "$REL"

cat >"/etc/systemd/system/$UNIT" <<CONF
[Unit]
Description=Daily AI News
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_AS
Group=$RUN_AS
WorkingDirectory=$BASE/current
Environment=NODE_ENV=production PORT=$PORT DATA_DIR=$DATA
EnvironmentFile=-$ENV_FILE
ExecStart=$BUN src/server.ts
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
CONF
systemctl daemon-reload

if [ -n "$OLD_PID" ] && [ "$OLD_UNIT" != "$UNIT" ]; then
  echo "== Taking over port $PORT"
  case "$OLD_UNIT" in
    *.service) systemctl disable --now "$OLD_UNIT" ;;
    *) kill "$OLD_PID" 2>/dev/null || true ;;
  esac
  for _ in $(seq 1 20); do kill -0 "$OLD_PID" 2>/dev/null || break; sleep 0.5; done
  sleep 3
  if [ -n "$(port_pid)" ]; then
    echo "Something started the old program again (process $(port_pid)). Stop whatever starts it, then run this script again." >&2
    rm -rf "$REL"
    exit 1
  fi
  if [ ! -d "$DATA/db" ] && [ -d "$OLD_DATA" ]; then
    echo "Copying the data from $OLD_DATA to $DATA (the old folder is left in place)"
    cp -a "$OLD_DATA/." "$DATA/"
  fi
  # Settings the old program was started with (its secret key above all) carry over, unless set here already.
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    if ! grep -q "^${line%%=*}=" "$ENV_FILE"; then
      echo "$line" >>"$ENV_FILE"
      echo "Kept the old program's ${line%%=*} in $ENV_FILE"
    fi
  done <<<"$OLD_SETTINGS"
fi
chown -R "$RUN_AS:$RUN_AS" "$DATA"
chmod 700 "$DATA"

echo "== Starting"
healthy() {
  for _ in $(seq 1 30); do
    if curl -fsS -m 5 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
ln -sfn "$REL" "$BASE/current"
systemctl enable "$UNIT" >/dev/null 2>&1
systemctl restart "$UNIT"
if ! healthy; then
  echo "The new release did not answer its health check. Its last log lines:" >&2
  journalctl -u "$UNIT" -n 40 --no-pager >&2 || true
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    ln -sfn "$PREV" "$BASE/current"
    systemctl restart "$UNIT"
    echo "Went back to the release before ($PREV)." >&2
  fi
  rm -rf "$REL"
  exit 1
fi

if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
  echo "== Firewall (ufw): allowing 80 and 443"
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
fi

# Keep this release and the two before it.
find "$BASE/releases" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n +4 | xargs -r rm -rf

echo
echo "Done. Daily AI News is running from $REL"
echo "  Open:      http://$HOST/"
echo "  HTTPS:     Settings > Server tab > Domain and HTTPS (Get test certificate, then Switch to production)"
echo "  Data:      $DATA"
echo "  Settings:  $ENV_FILE (then: systemctl restart dailynews)"
echo "  Logs:      journalctl -u dailynews -f"
REMOTE
