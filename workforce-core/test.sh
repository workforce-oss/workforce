#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  "") exec npm test ;;
  coverage) exec npm run test:coverage ;;
  schema/generate_schema.ts) npm run test:file -- "tests/$1" ;;
  *.ts) exec npm run test:file -- "tests/$1" ;;
  *) exec npm run test:file -- "tests/$1/**/*.spec.ts" ;;
esac

mv flow-json-schema.json ../docs/mkdocs/docs/flows/flow-json-schema.json

mv channel-json-schema.json ../docs/mkdocs/docs/flows/channels/channel-json-schema.json
mv documentation-json-schema.json ../docs/mkdocs/docs/flows/documentation/documentation-json-schema.json
mv resource-json-schema.json ../docs/mkdocs/docs/flows/resources/resource-json-schema.json
mv task-json-schema.json ../docs/mkdocs/docs/flows/tasks/task-json-schema.json
mv tool-json-schema.json ../docs/mkdocs/docs/flows/tools/tool-json-schema.json
mv tracker-json-schema.json ../docs/mkdocs/docs/flows/trackers/tracker-json-schema.json

mv credential-json-schema.json ../docs/mkdocs/docs/credentials/credential-json-schema.json
mv worker-json-schema.json ../docs/mkdocs/docs/workers/worker-json-schema.json
mv document-repository-json-schema.json ../docs/mkdocs/docs/document-repositories/document-repository-json-schema.json
mv skill-json-schema.json ../docs/mkdocs/docs/skills/skill-json-schema.json

mv user-json-schema.json ../docs/mkdocs/docs/identity/user-json-schema.json
mv org-json-schema.json ../docs/mkdocs/docs/identity/org-json-schema.json
mv org-user-json-schema.json ../docs/mkdocs/docs/identity/org-user-json-schema.json

mv identity-api-schema.json ../docs/mkdocs/docs/api/identity-api-schema.json
mv org-resource-api-schema.json ../docs/mkdocs/docs/api/workforce-api-schema.json
mv flow-resource-api-schema.json ../docs/mkdocs/docs/api/flow-subresource-api-schema.json
