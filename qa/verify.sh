#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

if command -v heavy >/dev/null && [[ -z "${HEAVY_SLOT:-}" ]]; then
  exec env HEAVY_MAX_WAIT=2147483647 heavy bash "$0" "$@"
fi

mode="${1:---suite}"
[[ "$mode" == --suite || "$mode" == --browser ]] || {
  printf 'Uso: %s [--suite|--browser]\n' "$0" >&2
  exit 2
}

sha="$(git rev-parse HEAD)"
if [[ -n "${DECISION_BOARD_EXPECTED_SHA:-}" ]]; then
  [[ "$sha" == "$DECISION_BOARD_EXPECTED_SHA" && -z "$(git status --porcelain)" ]] || {
    printf 'O pre-push precisa do checkout limpo no commit enviado.\n' >&2
    exit 1
  }
fi

evidence="$(mktemp -d "${TMPDIR:-/tmp}/decision-board-verify.XXXXXX")"
printf 'Evidência em %s\n' "$evidence"
printf '%s\n' "$sha" > "$evidence/sha"
db="decision-board-qa-${evidence##*.}"
ready="$evidence/ready.json"
server_pid=
db_started=
cleanup() {
  rm -f "$ready"
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if [[ -n "$db_started" ]]; then docker rm -f -v "$db" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker run --name "$db" --rm -d --tmpfs /var/lib/postgresql/data -p 127.0.0.1::5432 \
  -e POSTGRES_DB=decision_board -e POSTGRES_USER=decision_board \
  -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine >/dev/null
db_started=yes
for _ in {1..60}; do
  docker exec "$db" pg_isready -h 127.0.0.1 -U decision_board -d decision_board >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U decision_board -d decision_board >/dev/null
port="$(docker port "$db" 5432/tcp)"
[[ "$port" == 127.0.0.1:* ]]
export DATABASE_URL="postgresql://decision_board@${port}/decision_board?schema=public"
export BETTER_AUTH_URL=http://127.0.0.1:0 BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
export WEB_ORIGIN=http://localhost:5173 NODE_ENV=test JOBS_ENABLED=false MARKET_DATA_PROVIDER=manual
export BRAPI_TOKEN="" BRAPI_API_BASE_URL=http://127.0.0.1:1

corepack pnpm db:deploy | tee "$evidence/migrations.log"

if [[ "$mode" == --suite ]]; then
  bash scripts/check-test-budget.sh
  corepack pnpm lint | tee "$evidence/lint.log"
  corepack pnpm typecheck | tee "$evidence/types.log"
  corepack pnpm test | tee "$evidence/suite.log"
  corepack pnpm smoke:api | tee "$evidence/api-smoke.log"
fi

corepack pnpm build | tee "$evidence/build.log"
node apps/web/qa-server.mjs "$ready" >"$evidence/server.log" 2>&1 &
server_pid=$!
for _ in {1..120}; do
  [[ ! -s "$ready" ]] || break
  kill -0 "$server_pid" 2>/dev/null || break
  sleep 0.25
done
[[ -s "$ready" ]] || { cat "$evidence/server.log" >&2; exit 1; }
export DECISION_BOARD_QA_WEB_URL="$(node -p 'require(process.argv[1]).webUrl' "$ready")"
export DECISION_BOARD_QA_API_URL="$(node -p 'require(process.argv[1]).apiUrl' "$ready")"
export DECISION_BOARD_QA_REPORT="$evidence/playwright.json"
corepack pnpm exec playwright test --output "$evidence/browser" | tee "$evidence/browser.log"

if [[ -n "${DECISION_BOARD_EXPECTED_SHA:-}" ]]; then
  [[ "$(git rev-parse HEAD)" == "$sha" && -z "$(git status --porcelain)" ]]
fi
