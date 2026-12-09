#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

containers=()
keydir=$(mktemp -d)
cleanup() {
  for id in "${containers[@]:-}"; do
    if [[ -n "$id" ]]; then docker rm -fv "$id" >/dev/null; fi
  done
  rm -rf "$keydir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
start_container() {
  container=$(docker run -d "$@")
  containers+=("$container")
}
port() {
  docker port "$1" "$2/tcp" | awk -F: 'NR == 1 { print $NF }'
}
wait_for() {
  for ((i=0; i<60; i++)); do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  echo "Timed out waiting for $1" >&2
  return 1
}

start_container -p 127.0.0.1::5432 -e POSTGRES_USER=testuser -e POSTGRES_PASSWORD=password -e POSTGRES_DB=app postgres:13.3
export DB_CONNECTION_STRING="postgres://testuser:password@127.0.0.1:$(port "$container" 5432)/app"
wait_for docker exec "$container" pg_isready -U testuser -d app

start_container -p 127.0.0.1::6379 -e 'REDIS_ARGS=--requirepass password --user workforce-api on >password ~* allcommands allkeys allchannels' redis/redis-stack-server:7.2.0-v8
export BROKER_URI="redis://127.0.0.1:$(port "$container" 6379)/0"
wait_for docker exec "$container" redis-cli --user workforce-api -a password ping

start_container -p 127.0.0.1::8080 -p 127.0.0.1::50051 -e AUTHENTICATION_APIKEY_ENABLED=true -e AUTHENTICATION_APIKEY_USERS=test -e AUTHENTICATION_APIKEY_ALLOWED_KEYS=test cr.weaviate.io/semitechnologies/weaviate:1.26.6
export VECTOR_DB_PORT=$(port "$container" 8080) VECTOR_DB_GRPC_PORT=$(port "$container" 50051)
wait_for curl -fsS "http://127.0.0.1:$VECTOR_DB_PORT/v1/.well-known/ready"

export ENCRYPTION_PRIVATE_KEY="$keydir/private.pem" ENCRYPTION_PUBLIC_KEY="$keydir/public.pem"
export WORKFORCE_ENGINE_PRIVATE_KEY="$ENCRYPTION_PRIVATE_KEY" WORKFORCE_ENGINE_PUBLIC_KEY="$ENCRYPTION_PUBLIC_KEY"
export SECRET_SERVICE_PUBLIC_KEY="$ENCRYPTION_PUBLIC_KEY" WORKFORCE_API_PUBLIC_KEY="$ENCRYPTION_PUBLIC_KEY" STORAGE_API_PUBLIC_KEY="$ENCRYPTION_PUBLIC_KEY"
export PORT=$(node -e 'const s = require("net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')
export BASE_URL="http://127.0.0.1:$PORT" OAUTH2_ISSUER_URI="http://127.0.0.1:$PORT/insecure" SECRET_SERVICE_URI="http://127.0.0.1:$PORT"
export NODE_ENV=e2e
mocha --exit "tests/e2e/**/*.spec.ts" --timeout 30000
