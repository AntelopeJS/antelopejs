#!/bin/bash
# Starts PostgreSQL, Tempo and Grafana, then the demo with tracing on. Needs Docker, Node 24 and pnpm.
#
#   ./demo.sh        the core's own tracer
#   ./demo.sh sdk    the official OpenTelemetry SDK in its place
set -euo pipefail
cd "$(dirname "$0")"
COLLECTOR=http://127.0.0.1:4318
docker compose up -d --wait
(cd ../.. && pnpm install --frozen-lockfile && pnpm run build)
pnpm install --frozen-lockfile

node=(node)
if [[ ${1:-} == sdk ]]; then
  node=(node --import ./sdk.ts)
  export OTEL_SERVICE_NAME=shop-sdk OTEL_EXPORTER_OTLP_ENDPOINT=$COLLECTOR
  export OTEL_METRICS_EXPORTER=none OTEL_LOGS_EXPORTER=none
else
  export OTEL_SERVICE_NAME=shop ANTELOPEJS_TRACING_ENDPOINT=$COLLECTOR
fi
cat <<'TEXT'

Once "Started modules" shows, call the demo:
  curl http://localhost:5010/orders/7/availability
then open its trace in Grafana, a few seconds later:
  http://localhost:3000/explore?schemaVersion=1&orgId=1&panes=%7B%22a%22%3A%7B%22datasource%22%3A%22tempo%22%2C%22queries%22%3A%5B%7B%22refId%22%3A%22A%22%2C%22queryType%22%3A%22traceql%22%2C%22query%22%3A%22%7Bresource.service.name%3D~%5C%22shop.*%5C%22%7D%22%7D%5D%2C%22range%22%3A%7B%22from%22%3A%22now-1h%22%2C%22to%22%3A%22now%22%7D%7D%7D

TEXT
exec "${node[@]}" ../../dist/core/cli/index.js project dev
