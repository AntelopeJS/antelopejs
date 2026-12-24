#!/usr/bin/env python3
"""Whether tracing costs anything while it is off: CPU time per request and requests per second.

  MAIN=<folder> EXPERIMENT=<folder> DEMO_DATABASE_URL=<url> ./bench_off.py [rounds] > off.tsv

`bench.sh` runs its servers one after another, and the machine's speed drifts more between two of
them than the cost to find. Here the servers of a round run together and take turns every second, so
a drift reaches all of them. `absent` runs twice: its difference from itself is the noise.

MAIN and EXPERIMENT are the folders `bench.sh` describes. The raw rows go to the standard output and
the summary to the standard error.
"""

import os
import random
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROUNDS = int(sys.argv[1]) if len(sys.argv) > 1 else 10
WARM_UP_LAPS = 3
TURNS = 12
PATHS = ["/hello", "/orders/7"]
SERVER_CORE, LOAD_CORE = "0", "2"
ARMS = {"absent": "MAIN", "absent-again": "MAIN", "off": "EXPERIMENT"}
PORTS = {arm: 5021 + index for index, arm in enumerate(ARMS)}
HERE = Path(__file__).parent
WORK = Path(tempfile.mkdtemp(prefix="tracing-off.", dir=Path.home()))
TICKS_PER_MS = os.sysconf("SC_CLK_TCK") / 1000


def command(arm, action):
    """`ajs project <action>` of an arm, whose project folder records its builds and its port."""
    builds = os.environ[ARMS[arm]]
    environment = {
        **os.environ,
        "DEMO_API": f"{builds}/api",
        "DEMO_SQL": f"{builds}/sql",
        "DEMO_PORT": str(PORTS[arm]),
        "NODE_ENV": "production",
        "AJS_NO_UPDATE_CHECK": "1",
        "CI": "1",
    }
    environment.pop("ANTELOPEJS_TRACING_ENDPOINT", None)
    cli = f"{builds}/core/dist/core/cli/index.js"
    return {"args": ["node", cli, "project", action], "cwd": WORK / arm, "env": environment, "stdout": sys.stderr}


def get(arm, path):
    with urllib.request.urlopen(f"http://127.0.0.1:{PORTS[arm]}{path}") as response:
        return response.read().decode()


def start(arm):
    options = command(arm, "start")
    server = subprocess.Popen(["taskset", "-c", SERVER_CORE, *options.pop("args")], **options)
    for _ in range(100):
        try:
            assert '"sku":"sku-10"' in get(arm, "/orders/7")
            return server
        except OSError:
            time.sleep(0.1)
    sys.exit(f"the {arm} server did not start")


def load(arm, path, seconds):
    """Requests answered and the seconds they took. Stops the benchmark on any failed request."""
    url = f"http://127.0.0.1:{PORTS[arm]}{path}"
    report = subprocess.check_output(["taskset", "-c", LOAD_CORE, "wrk", "-t1", "-c32", f"-d{seconds}s", url], text=True)
    if "Non-2xx" in report or "Socket errors" in report:
        sys.exit(report)
    requests, elapsed = re.search(r"(\d+) requests in ([\d.]+)s", report).groups()
    return int(requests), float(elapsed)


def cpu_ms(server):
    user, system = Path(f"/proc/{server.pid}/stat").read_text().split()[13:15]
    return (int(user) + int(system)) / TICKS_PER_MS


def interval(differences):
    """The 95% bootstrap interval of a mean."""
    draw = random.Random(0)
    means = sorted(statistics.fmean(draw.choices(differences, k=len(differences))) for _ in range(10_000))
    return means[250], means[-251]


for arm in ARMS:
    shutil.copytree(HERE, WORK / arm, symlinks=True, ignore=shutil.ignore_patterns(".antelope"))
    subprocess.run(**command(arm, "build"), check=True)

shuffle = random.Random(0)
totals = {}
print("round\tturn\tarm\tpath\trequests\tseconds\tcpu_ms")
for number in range(ROUNDS):
    first = number % len(ARMS)
    servers = {arm: start(arm) for arm in [*list(ARMS)[first:], *list(ARMS)[:first]]}
    for _ in range(WARM_UP_LAPS):
        for path in PATHS:
            for arm in servers:
                load(arm, path, 2)
    for turn in range(TURNS):
        for path in PATHS:
            for arm in shuffle.sample(list(ARMS), len(ARMS)):
                before = cpu_ms(servers[arm])
                requests, seconds = load(arm, path, 1)
                spent = cpu_ms(servers[arm]) - before
                print(number, turn, arm, path, requests, seconds, spent, sep="\t", flush=True)
                total = totals.setdefault((path, arm, number), [0, 0.0, 0.0])
                totals[path, arm, number] = [total[0] + requests, total[1] + seconds, total[2] + spent]
    for server in servers.values():
        server.terminate()
        server.wait()

metrics = {"CPU µs per request": lambda n, s, cpu: 1000 * cpu / n, "requests per second": lambda n, s, cpu: n / s}
print(f"\n{ROUNDS} rounds of {TURNS} turns, {sum(t[0] for t in totals.values()):,} requests, 0 failed", file=sys.stderr)
for path in PATHS:
    for name, metric in metrics.items():
        values = {arm: [metric(*totals[path, arm, n]) for n in range(ROUNDS)] for arm in ARMS}
        print(f"\n{path}, 32 connections, {name}", file=sys.stderr)
        for arm, own in values.items():
            differences = [100 * (x / base - 1) for x, base in zip(own, values["absent"])]
            low, high = interval(differences)
            note = "" if arm == "absent" else f"  {statistics.fmean(differences):+.2f}%, 95% interval {low:+.2f} to {high:+.2f}"
            print(f"  {arm:13}{statistics.median(own):10.1f}{note}", file=sys.stderr)
shutil.rmtree(WORK)
