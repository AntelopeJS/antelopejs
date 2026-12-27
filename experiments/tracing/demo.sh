#!/bin/bash
# Starts PostgreSQL, Tempo and Grafana, then the shop with the official OpenTelemetry SDK.
# Needs Docker, Node 24 and pnpm.
set -euo pipefail
cd "$(dirname "$0")"
docker compose up -d --wait
(cd ../.. && pnpm install --frozen-lockfile && pnpm run build)
pnpm install --frozen-lockfile

export OTEL_SERVICE_NAME=shop OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4320
export OTEL_METRICS_EXPORTER=none OTEL_LOGS_EXPORTER=none
export OTEL_NODE_ENABLED_INSTRUMENTATIONS=http,undici,pg
cat <<'TEXT'

Once "Started modules" shows, call the shop:
  curl http://localhost:5020/orders/7/availability
then open its trace in Grafana, a few seconds later:
  http://localhost:3010/explore?schemaVersion=1&orgId=1&panes=%7B%22a%22%3A%7B%22datasource%22%3A%22tempo%22%2C%22queries%22%3A%5B%7B%22refId%22%3A%22A%22%2C%22queryType%22%3A%22traceql%22%2C%22query%22%3A%22%7Bresource.service.name%3D%5C%22shop%5C%22%7D%22%7D%5D%2C%22range%22%3A%7B%22from%22%3A%22now-1h%22%2C%22to%22%3A%22now%22%7D%7D%7D

TEXT
exec node --import ./tracing.mjs ../../dist/core/cli/index.js project dev
