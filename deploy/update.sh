#!/bin/sh
# Pulls the latest main from GitHub and rebuilds the dashboard, but only when something changed.
# Run from cron/systemd on the server; see deploy/README.md.
set -eu
cd "$(dirname "$0")/.."

git fetch --quiet origin main
if [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ]; then
  exit 0
fi

echo "$(date -Is) updating $(git rev-parse --short HEAD) -> $(git rev-parse --short origin/main)"
# --ff-only refuses to touch local edits on the server instead of overwriting them.
git merge --ff-only --quiet origin/main
# The image is built before the old container is replaced, so a failed build leaves the running version up.
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null
echo "$(date -Is) running $(git rev-parse --short HEAD)"
