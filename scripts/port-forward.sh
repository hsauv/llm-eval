#!/usr/bin/env bash
# Port-forward the self-hosted otel-lgtm stack so the local eval runner can push
# OTLP metrics (4318) and you can open Grafana (3000).
#
#   ./scripts/port-forward.sh
#
# Then, in another shell:
#   export LLM_EVAL_METRICS_BACKEND=otlp
#   export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
#   python -m llm_eval.loop
#
# Grafana: http://localhost:3000  (import grafana/llm-eval-dashboard.json)
set -euo pipefail

NS="${OTEL_NS:-otel-demo}"
SVC="${OTEL_SVC:-otel-lgtm}"

echo "Port-forwarding svc/$SVC in namespace $NS → localhost:3000 (Grafana), localhost:4318 (OTLP/HTTP)"
exec kubectl -n "$NS" port-forward "svc/$SVC" 3000:3000 4318:4318
