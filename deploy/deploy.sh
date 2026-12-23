#!/usr/bin/env bash
# Builds the portal here and ships the app to the "christmas" LXC (102) on Farore. Run from anywhere: ./deploy/deploy.sh
# No Docker there: the host is short on RAM, so Bun runs directly as a systemd service.
# Settings live in /etc/xmas.env and calibration data in /var/lib/xmas; neither is touched by a deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${HOST:-root@farore} CT=${CT:-102}
bun install --frozen-lockfile
bun run build
COPYFILE_DISABLE=1 tar --no-xattrs --exclude node_modules --exclude data -cz \
  package.json bun.lock deploy/xmas.service packages |
  ssh "$HOST" "pct exec $CT -- bash -ec '
    command -v ffmpeg >/dev/null || { apt-get update -qq </dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends ffmpeg </dev/null >/dev/null; } # clips; stdin is the tarball
    rm -rf /opt/xmas.new && mkdir -p /opt/xmas.new /var/lib/xmas && tar xz --no-same-owner -C /opt/xmas.new
    cd /opt/xmas.new && /usr/local/bin/bun install --frozen-lockfile --production
    install -m644 deploy/xmas.service /etc/systemd/system/xmas.service
    rm -rf /opt/xmas.old; if [ -d /opt/xmas ]; then mv /opt/xmas /opt/xmas.old; fi; mv /opt/xmas.new /opt/xmas
    systemctl daemon-reload
    if [ -f /etc/xmas.env ]; then systemctl enable -q xmas; systemctl restart xmas; sleep 3; systemctl --no-pager -n 5 status xmas; else echo no /etc/xmas.env yet: not started; fi
  '"
