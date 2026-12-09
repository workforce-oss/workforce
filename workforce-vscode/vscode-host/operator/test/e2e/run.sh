#!/usr/bin/env bash
set -euo pipefail
qa_dir=$(mktemp -d)
export KUBECONFIG="$qa_dir/kubeconfig"
suffix=$(basename "$qa_dir" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')
export KIND_CLUSTER="workforce-test-$suffix"
trap 'kind delete cluster --name "$KIND_CLUSTER"; rm -rf "$qa_dir"' EXIT
kind create cluster --name "$KIND_CLUSTER" --image "${KIND_NODE_IMAGE:-kindest/node:v1.31.12}" --wait 180s
go test ./test/e2e/ -count=1 -v -ginkgo.v
