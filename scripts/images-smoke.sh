#!/usr/bin/env bash
#
# Run the images that are already built, the way the README starts them, and use the
# app in two browsers. Building an image only proves that it builds.
#
#   1. migrate and seed run and exit 0, and every service becomes healthy
#   2. two people sign in, edit one document and see each other, and a reload keeps it
#   3. every service stops cleanly on SIGTERM
#
# It is safe for your development data: it runs as its own compose project
# (collab-smoke), with the database in memory, and removes that project at the end.
#
# Needs .env with AUTH_SECRET, ports 3000, 4000, 4100, 4101, 5440 and 6386 free, and
# the images collab-migrate, collab-api, collab-sync and collab-web.
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -p collab-smoke -f infra/docker-compose.yml
  -f infra/docker-compose.smoke.yml --profile app)
SERVICES=(api sync sync-2 web)

on_exit() {
  local status=$?
  if [[ $status -ne 0 ]]; then "${COMPOSE[@]}" logs --tail 60 >&2 || true; fi
  "${COMPOSE[@]}" down >/dev/null 2>&1 || true
}
trap on_exit EXIT

state() { docker inspect --format "$2" "$("${COMPOSE[@]}" ps -aq "$1")"; }

echo "==> Starting the images"
"${COMPOSE[@]}" up -d --no-build

for service in "${SERVICES[@]}"; do
  for _ in $(seq 1 60); do
    [[ "$(state "$service" '{{.State.Health.Status}}')" == healthy ]] && break
    sleep 2
  done
  echo "  ${service}: $(state "$service" '{{.State.Health.Status}}')"
  [[ "$(state "$service" '{{.State.Health.Status}}')" == healthy ]]
done
# The container check accepts a degraded service. These do not: -f fails on a 503.
for port in 4000 4100 4101; do
  curl -sSf "http://localhost:${port}/health"
  echo
done

echo "==> Using the app"
pnpm --filter @docs/e2e exec playwright test editing.spec.ts --project=chromium \
  -g 'edits from each side|edits survive a reload'

echo "==> Stopping with SIGTERM"
"${COMPOSE[@]}" stop --timeout 20 "${SERVICES[@]}"
failed=0
for service in "${SERVICES[@]}"; do
  code="$(state "$service" '{{.State.ExitCode}}')"
  echo "  ${service}: exit code ${code}"
  # Next.js closes its server and then exits with 143 by design (128 + SIGTERM). A
  # service that ignored the signal is killed after the timeout, and that is 137.
  expected=0
  if [[ "$service" == web ]]; then expected=143; fi
  [[ "$code" == "$expected" ]] || failed=1
done
exit "$failed"
