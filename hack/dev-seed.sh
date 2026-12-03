#!/usr/bin/env bash
# Use a separate loopback fixture stack so a backend port-forward cannot receive seed writes.
set -euo pipefail
backend_dir="$("$(dirname "$0")/backend-checkout.sh")"
cd "$backend_dir"

if [[ ! -x bin/ai-grid-provider-backend || ! -x bin/ai-grid-fake-infra ]]; then
  echo "Run make dev-fake first to build the fixture stack." >&2
  exit 1
fi

temp_dir="$(mktemp -d)"
stack_pid=''
cleanup() {
  if [[ -n "$stack_pid" ]]; then
    kill "$stack_pid" 2>/dev/null || true
    wait "$stack_pid" 2>/dev/null || true
  fi
  rm -rf "$temp_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

DEV_HOST=127.0.0.1 DEV_GRPC_PORT=0 DEV_HTTP_PORT=0 DEV_DRAFT_ADDRESS='' \
  DEV_HUB_PORT="${DEV_SEED_HUB_PORT:-19091}" DEV_KEYCLOAK_PORT="${DEV_SEED_KEYCLOAK_PORT:-19093}" \
  DEV_KUBECONFIG="$temp_dir/kubeconfig" DEV_HUB_CA="$temp_dir/hub-ca.crt" \
  DEV_FIXTURES=fixtures/default DEV_CATALOG=bin/dev-catalog.git \
  AI_GRID_GIT_URL='' AI_GRID_GIT_BRANCH=main AI_GRID_GIT_TOKEN_FILE='' \
  bash hack/dev-fake.sh >"$temp_dir/stack.log" 2>&1 &
stack_pid=$!

address=''
for _ in $(seq 1 100); do
  address="$(sed -nE 's/.*ai-grid-provider-backend listening.*grpc=(127\.0\.0\.1:[0-9]+).*/\1/p' "$temp_dir/stack.log" | tail -1)"
  [[ -n "$address" ]] && break
  kill -0 "$stack_pid" 2>/dev/null || break
  sleep 0.1
done
if [[ -z "$address" ]]; then
  cat "$temp_dir/stack.log" >&2
  echo "The local seed stack did not start." >&2
  exit 1
fi

rpc() {
  curl --silent --show-error --fail-with-body --max-time 20 --noproxy '*' \
    -H 'Content-Type: application/json' -H 'Connect-Protocol-Version: 1' \
    --data "$2" "http://$address/ai_grid.v1.$1"
}

model_id=local-demo-opt-125m
models="$(rpc Models/List '{}')"
if ! jq -e --arg id "$model_id" 'any(.items[]?; .id == $id)' <<<"$models" >/dev/null; then
  model="$(jq -n --arg id "$model_id" '{object: {
    id: $id, metadata: {name: $id, annotations: {"openshift.io/display-name": "Local demo model"}},
    spec: {
      model: {uri: "hf://facebook/opt-125m"}, replicas: 1,
      main: {image: "quay.io/example/vllm:latest", requests: {cpu: "100m", memory: "1Gi"}},
      placement: {labelSelector: {matchExpressions: [{key: "name", operator: "In", values: ["site-paris-1"]}]}}
    }
  }}')"
  if ! result="$(rpc Models/Create "$model")"; then
    # Another seed run can create the same model between List and Create.
    jq -e '.code == "already_exists"' <<<"$result" >/dev/null || { printf '%s\n' "$result" >&2; exit 1; }
  fi
fi

tenant_id="$(jq -er '.[] | select(.alias == "acme-robotics") | .id' fixtures/default/organizations.json)"
subscription="$(jq -n --arg tenant "$tenant_id" --arg model "$model_id" '{
  requestToken: "c5691ebd-129b-4acb-a8ed-4b1e9541ddec", # gitleaks:allow — fixture idempotency key
  object: {
    id: "local-demo-subscription",
    metadata: {name: "local-demo-subscription", annotations: {"openshift.io/display-name": "Local demo subscription"}},
    spec: {
      organization: {id: $tenant},
      owner: {groups: ["engineering"]},
      modelRefs: [{name: $model, tokenRateLimits: [{limit: "5000", window: "1h"}]}]
    }
  }
}')"
if ! result="$(rpc Subscriptions/Create "$subscription")"; then
  printf '%s\n' "$result" >&2
  exit 1
fi
subscription_id="$(jq -er '.object.id' <<<"$result")"
printf 'Local demo model: %s\nLocal demo subscription: %s\n' "$model_id" "$subscription_id"
