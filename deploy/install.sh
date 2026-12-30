#!/usr/bin/env bash
# Installs `ollama-monitor serve` as a systemd service, or updates it. Run it as yourself: it asks for sudo where it needs it.
#   deploy/install.sh              install or update; the token and settings in /etc/ollama-monitor/env are kept
#   deploy/install.sh --uninstall  remove the service and its files, except the settings
#   DESTDIR=/some/dir deploy/install.sh   only put the files there, without sudo or systemd
set -euo pipefail

APP=/opt/ollama-monitor
CONF=/etc/ollama-monitor/env
UNIT=/etc/systemd/system/ollama-monitor.service
DESTDIR=${DESTDIR:-}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

fail() { echo "install: $*" >&2; exit 1; }
root() { if [ -n "$DESTDIR" ]; then "$@"; else sudo "$@"; fi; }

[ "$(uname -s)" = Linux ] || fail 'needs Linux with systemd'
[ "$(id -u)" != 0 ] || [ -n "$DESTDIR" ] || fail 'run it as yourself, not with sudo: it needs your Node and pnpm'

if [ "${1:-}" = --uninstall ]; then
  root systemctl disable --now ollama-monitor.service || true
  root rm -rf "$UNIT" "$APP"
  root systemctl daemon-reload
  echo "Removed. The settings are still in $CONF."
  exit 0
fi
[ $# = 0 ] || fail "unknown option: $1"

command -v node >/dev/null || fail 'Node is not in the PATH'
command -v pnpm >/dev/null || fail 'pnpm is not in the PATH'
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || fail 'needs Node 22 or newer'

# Built and gathered here first, so that a failure leaves the installed version alone.
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
(cd "$here" && pnpm install --frozen-lockfile && pnpm build)
mkdir "$stage/app"
cp -r "$here/dist" "$here/package.json" "$here/pnpm-lock.yaml" "$here/pnpm-workspace.yaml" "$here/LICENSE" "$here/THIRD_PARTY_NOTICES" "$stage/app/"
(cd "$stage/app" && pnpm install --prod --frozen-lockfile --prefer-offline)
# Its own copy of Node: the one in the PATH is often in a home directory, which the service cannot read, and changes with updates.
cp "$(node -p process.execPath)" "$stage/app/node"
"$stage/app/node" "$stage/app/dist/cli.js" --help >/dev/null || fail 'the gathered program does not start'

# The models directory is often readable by this group only; a group that does not exist would stop the service from starting.
if getent group ollama >/dev/null; then sed 's/^#ollama-group# //' "$here/deploy/ollama-monitor.service"; else sed '/^#ollama-group#/d' "$here/deploy/ollama-monitor.service"; fi > "$stage/unit"

root mkdir -p "$DESTDIR$(dirname "$APP")" "$DESTDIR$(dirname "$UNIT")"
root rm -rf "$DESTDIR$APP.new"
root cp -r --no-preserve=ownership "$stage/app" "$DESTDIR$APP.new"
root chmod -R u=rwX,go=rX "$DESTDIR$APP.new"
root rm -rf "$DESTDIR$APP"
root mv "$DESTDIR$APP.new" "$DESTDIR$APP"
root install -m 644 "$stage/unit" "$DESTDIR$UNIT"

if ! root test -e "$DESTDIR$CONF"; then
  (
    umask 077
    cat > "$stage/env" <<SETTINGS
# Read by ollama-monitor.service. After a change: sudo systemctl restart ollama-monitor
OLLAMA_MONITOR_TOKEN=$(node -p 'crypto.randomBytes(24).toString("hex")')
# Options of "serve", such as --host, --port, --ollama and --unit
OLLAMA_MONITOR_ARGS=--host 0.0.0.0 --port 11435
SETTINGS
  )
  root install -d -m 700 "$DESTDIR$(dirname "$CONF")"
  root install -m 600 "$stage/env" "$DESTDIR$CONF"
fi

if [ -n "$DESTDIR" ]; then
  echo "Files are in $DESTDIR."
  exit 0
fi

sudo systemctl daemon-reload
sudo systemctl enable ollama-monitor.service
sudo systemctl restart ollama-monitor.service
sleep 3
if ! systemctl is-active --quiet ollama-monitor.service; then
  journalctl -u ollama-monitor -n 5 --no-pager -o cat || true
  fail 'the service does not stay up; if the port is in use, stop the other "serve" first'
fi
echo
journalctl -u ollama-monitor -n 20 --no-pager -o cat | grep -E '^ *http://|^Monitoring' | sort -u || true
echo "Token   sudo grep TOKEN $CONF"
echo 'Sign in by adding /#token=<token> to an address above.'
