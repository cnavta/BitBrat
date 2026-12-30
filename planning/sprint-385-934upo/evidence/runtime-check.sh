#!/usr/bin/env bash
# Sprint 385 runtime check: inject events with the real event.send tool into a containerized
# api-gateway and compare what reaches the bus, auth, event-router and PostgreSQL.
#
# Services run from bitbrat-base:latest with this worktree's build mounted over /workspace/dist, so no
# image is built. IMAGE_ONLY=true mounts nothing and runs the code inside ${BASE_IMAGE:-bitbrat-base:latest}. Requires `npm run build` first. Everything is removed on exit.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
P="s385check-$$"
LOGS="${RUNTIME_LOG_DIR:-$(mktemp -d)}"
[ -f "$ROOT/dist/src/apps/api-gateway.js" ] || { echo "run npm run build first"; exit 2; }

cleanup() {
  for s in gw auth router persist; do docker logs "$P-$s" > "$LOGS/$s.log" 2>&1; done
  docker rm -f "$P-gw" "$P-auth" "$P-router" "$P-persist" "$P-nats" "$P-pg" > /dev/null 2>&1
  docker network rm "$P" > /dev/null 2>&1
  echo "service logs: $LOGS"
}
trap cleanup EXIT
MOUNTS=(-v "$ROOT/dist/src:/workspace/dist:ro" -v "$ROOT/architecture.yaml:/workspace/architecture.yaml:ro")
[ "${IMAGE_ONLY:-false}" = true ] && MOUNTS=()
port() { docker port "$P-$1" "$2/tcp" | head -1 | sed 's/.*://'; }

docker network create "$P" > /dev/null || exit 1
docker run -d --name "$P-nats" --network "$P" --network-alias nats --tmpfs /tmp -p 127.0.0.1::4222 nats:2.10-alpine -js > /dev/null || exit 1
docker run -d --name "$P-pg" --network "$P" --network-alias postgres --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=bitbrat -e POSTGRES_DB=bitbrat -e POSTGRES_HOST_AUTH_METHOD=trust \
  -v "$ROOT/infrastructure/postgres/init:/docker-entrypoint-initdb.d:ro" -p 127.0.0.1::5432 pgvector/pgvector:pg15 > /dev/null || exit 1
alive() { [ "$(docker inspect -f '{{.State.Running}}' "$P-$1" 2>/dev/null)" = true ] || { echo "container $1 is not running:"; docker logs --tail 15 "$P-$1" 2>&1; return 1; }; }
for _ in $(seq 1 60); do docker exec "$P-pg" psql -h 127.0.0.1 -U bitbrat -c 'select 1' > /dev/null 2>&1 && break; alive pg || exit 1; sleep 0.5; done
{ cat "$ROOT"/infrastructure/postgres/migrations/*.sql
  # Route initial events through auth, like the seeded initial-contextualization rule.
  cat <<'SQL'
INSERT INTO routing_rules (id, data) VALUES ('s385', '{"id":"s385","enabled":true,"priority":1,"logic":"{\"==\":[{\"var\":\"routing.stage\"},\"initial\"]}","routing":{"stage":"contextualization","slip":[{"v":"1","id":"auth","nextTopic":"internal.auth.v1","maxAttempts":3}]},"enrichments":{}}');
SQL
} | docker exec -i "$P-pg" psql -q -h 127.0.0.1 -U bitbrat -d bitbrat > "$LOGS/migrations.log" 2>&1

run_service() { # name, SERVICE_NAME, entry
  docker run -d --name "$P-$1" --network "$P" ${MOUNTS[@]+"${MOUNTS[@]}"} \
    -e SERVICE_NAME="$2" -e SERVICE_PORT=3000 -e PORT=3000 -e LOG_LEVEL=info -e MESSAGE_BUS_DRIVER=nats -e NATS_URL=nats://nats:4222 \
    -e BUS_PREFIX=s385. -e PERSISTENCE_DRIVER=postgres -e DATABASE_URL=postgres://bitbrat@postgres:5432/bitbrat \
    -e PERSISTENCE_SNAPSHOT_MODE=all -e PERSISTENCE_INCLUDE_RAW_PAYLOADS=true -e PERSISTENCE_MAX_SNAPSHOT_BYTES=1048576 -e PERSISTENCE_TTL_DAYS=7 -e TWITCH_CLIENT_ID=unused -e TWITCH_CLIENT_SECRET=unused -e MCP_AUTH_TOKEN=runtime-check -e API_GATEWAY_ALLOW_ANONYMOUS_WS=true \
    -e API_GATEWAY_DEV_AUTO_GRANT=true -e BIT_AUTO_REGISTER=false -p 127.0.0.1::3000 "${BASE_IMAGE:-bitbrat-base:latest}" node "dist/apps/$3.js" > /dev/null
}
run_service gw api-gateway api-gateway
run_service auth auth auth-service
run_service router event-router event-router-service
run_service persist persistence persistence-service
wait_healthy() { # polls one service; stops at once if its container died
  for _ in $(seq 1 60); do
    curl -fsS "http://127.0.0.1:$(port "$1" 3000)/healthz" > /dev/null 2>&1 && { echo "health $1: yes"; return 0; }
    alive "$1" || return 1; sleep 0.5
  done
  echo "health $1: no"; return 1
}
pids=(); for s in gw auth router persist; do wait_healthy "$s" & pids+=($!); done
for p in "${pids[@]}"; do wait "$p" || exit 1; done

cd "$ROOT" && GATEWAY_WS="ws://127.0.0.1:$(port gw 3000)/ws/v1" NATS="nats://127.0.0.1:$(port nats 4222)" \
  PG="postgres://bitbrat@127.0.0.1:$(port pg 5432)/bitbrat" node planning/sprint-385-934upo/evidence/runtime-check.js
