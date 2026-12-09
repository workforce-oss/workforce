#!/usr/bin/env bash
set -euo pipefail

project_dir=$(cd "$(dirname "$0")" && pwd)
(
    cd "$project_dir"
    if [[ ! -d node_modules ]]; then yarn install --frozen-lockfile; fi
    npm run build -w workforce-core -w workforce-api-client -w workforce-cli
) >&2

export WORKFORCE_OAUTH2_ISSUER_URI="${WORKFORCE_OAUTH2_ISSUER_URI:-http://localhost:8084/insecure}"
export WORKFORCE_OAUTH2_CLIENT_ID="${WORKFORCE_OAUTH2_CLIENT_ID:-workforce-cli}"
export WORKFORCE_API_URL="${WORKFORCE_API_URL:-http://localhost:8084/workforce-api}"
exec node "$project_dir/workforce-cli/dist/index.js" "$@"
