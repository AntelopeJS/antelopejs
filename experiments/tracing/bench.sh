#!/bin/bash
# Requests per second and latency of the demo with tracing absent, off and on, and with the official
# OpenTelemetry SDK (sdk.ts) in place of the core's tracer. Every arm runs once per round on a fresh
# server, in a random order.
#
#   MAIN=<folder> EXPERIMENT=<folder> ./bench.sh [rounds] > results.tsv
#
# MAIN holds built checkouts of main: core, api and sql. EXPERIMENT holds the same three of the
# experiment branch. Needs wrk, four cores, and `docker compose up -d --wait` in this folder.
set -euo pipefail
cd "$(dirname "$0")"
: "${MAIN:?}" "${EXPERIMENT:?}"
ROUNDS=${1:-10}
SECONDS_PER_RUN=${SECONDS_PER_RUN:-5}
PORT=5020
SERVER_CORE=0 DATABASE_CORE=1 LOAD_CORE=2 COLLECTOR_CORE=3
ARMS=(absent absent-again off on sdk)
WORK=$(mktemp -d "${TMPDIR:-$HOME}/tracing-bench.XXXXXX")
export DEMO_PORT=$PORT NODE_ENV=production AJS_NO_UPDATE_CHECK=1 CI=1

log() { echo "$*" >&2; }

# A container's own address, which skips the unpinned process Docker forwards published ports with.
address() {
  docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(docker compose ps -q "$1")"
}

pin() { docker update --cpuset-cpus "$2" "$(docker compose ps -q "$1")" >/dev/null; }

spans() {
  curl -s localhost:3200/metrics |
    awk '/^tempo_distributor_spans_received_total/ { n += $NF } END { printf "%d", n }'
}

# One project per set of builds: `project build` records the module folders it starts.
prepare() {
  local builds=$1 project=$WORK/$2
  mkdir "$project"
  cp -r antelope.config.ts package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json sdk.ts src node_modules "$project"
  (cd "$project" && DEMO_API=$builds/api DEMO_SQL=$builds/sql \
    node "$builds/core/dist/core/cli/index.js" project build >&2)
}

serve() {
  local builds=$MAIN project=$WORK/main options=()
  local -a environment=(DEMO=1)
  case $1 in
    off) builds=$EXPERIMENT project=$WORK/experiment ;;
    on)
      builds=$EXPERIMENT project=$WORK/experiment
      environment=(ANTELOPEJS_TRACING_ENDPOINT=$COLLECTOR OTEL_SERVICE_NAME=bench)
      ;;
    sdk)
      builds=$EXPERIMENT project=$WORK/experiment options=(--import ./sdk.ts)
      environment=(OTEL_EXPORTER_OTLP_ENDPOINT=$COLLECTOR OTEL_METRICS_EXPORTER=none
        OTEL_LOGS_EXPORTER=none OTEL_SERVICE_NAME=bench)
      ;;
  esac
  (cd "$project" && exec env "${environment[@]}" taskset -c $SERVER_CORE \
    node "${options[@]}" "$builds/core/dist/core/cli/index.js" project start) >"$WORK/$1.log" 2>&1 &
  SERVER=$!
  for _ in $(seq 100); do
    curl -sf "localhost:$PORT/hello" >/dev/null && return
    sleep 0.1
  done
  log "the $1 server did not start"; cat "$WORK/$1.log" >&2; exit 1
}

load() {
  taskset -c $LOAD_CORE wrk -t1 -c"$1" -d"$2s" --latency "http://127.0.0.1:$PORT$3"
}

# Prints requests, requests per second, p50 and p99 in ms, and failed requests.
measure() {
  load "$@" | awk '
    function ms(t) { return t ~ /us$/ ? t / 1000 : t ~ /ms$/ ? t + 0 : t * 1000 }
    $1 == "50%" { p50 = ms($2) } $1 == "99%" { p99 = ms($2) }
    /requests in/ { n = $1 } /^Requests\/sec/ { rps = $2 }
    /Non-2xx/ { failed += $NF } /Socket errors/ { gsub(",", ""); failed += $4 + $6 + $8 + $10 }
    END { printf "%d\t%.1f\t%.3f\t%.3f\t%d", n, rps, p50, p99, failed }'
}

cpu_ticks() { awk '{ print $14 + $15 }' "/proc/$SERVER/stat"; }

pin postgres $DATABASE_CORE; pin tempo $COLLECTOR_CORE; pin grafana $COLLECTOR_CORE
COLLECTOR=http://$(address tempo):4318
export DEMO_DATABASE_URL=postgres://postgres:postgres@$(address postgres):5432/postgres
prepare "$MAIN" main; prepare "$EXPERIMENT" experiment
trap 'kill $SERVER 2>/dev/null || true' EXIT
printf 'round\tarm\tpath\tconnections\trequests\trps\tp50\tp99\tfailed\tspans\tcpu_ticks\n'
for round in $(seq "$ROUNDS"); do
  for arm in $(shuf -e "${ARMS[@]}"); do
    serve "$arm"
    [[ $(curl -s "localhost:$PORT/orders/7") == *'"sku":"sku-10"'* ]] || { log "wrong answer"; exit 1; }
    load 32 5 /hello >/dev/null; load 32 5 /orders/7 >/dev/null
    for path in /hello /orders/7; do
      for connections in 32 1; do
        before=$(spans) ticks=$(cpu_ticks)
        result=$(measure $connections "$SECONDS_PER_RUN" $path)
        sleep 1
        ticks=$(($(cpu_ticks) - ticks))
        printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$round" "$arm" $path $connections "$result" \
          $(($(spans) - before)) $ticks
      done
    done
    kill -TERM $SERVER; wait $SERVER || true
    grep -i "dropped\|could not send" "$WORK/$arm.log" >&2 || true
  done
  log "round $round done"
done
