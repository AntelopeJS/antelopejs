"""Summarises bench.sh: the median and range of each arm, and its difference from its own main in the same round."""

import csv
import itertools
import os
import statistics
import sys



def p_value(left, right):
    """Two-sided exact Mann-Whitney test, by permutation of the ranks for small samples."""
    ranked = sorted(left + right)
    rank = {v: ranked.index(v) + (ranked.count(v) + 1) / 2 for v in ranked}
    ranks = [rank[v] for v in left + right]
    expected = sum(ranks) * len(left) / len(ranks)
    observed = abs(sum(ranks[: len(left)]) - expected)
    draws = itertools.combinations(ranks, len(left))
    total = extreme = 0
    for draw in draws:
        total += 1
        extreme += abs(sum(draw) - expected) >= observed - 1e-9
    return extreme / total


rows = list(csv.DictReader(open(sys.argv[1]), delimiter="\t"))
ARMS = sorted({r["arm"] for r in rows})
BASE = {arm: "version1-absent" if arm.startswith("version1") else "absent" for arm in ARMS}
rounds = min(
    len([r for r in rows if r["arm"] == a and r["path"] == "/orders/7" and r["connections"] == "1"])
    for a in ARMS
)
rows = [r for r in rows if int(r["round"]) <= rounds]
for row in rows:
    seconds = int(row["cpu_ticks"]) / os.sysconf("SC_CLK_TCK")
    row["CPU µs per request"] = 1e6 * seconds / int(row["requests"])
print(f"{rounds} rounds, {sum(int(r['requests']) for r in rows):,} requests, {sum(int(r['failed']) for r in rows)} failed\n")
for path, connections, metric in [
    ("/hello", "32", "rps"),
    ("/hello", "32", "CPU µs per request"),
    ("/hello", "1", "p50"),
    ("/orders/7", "32", "rps"),
    ("/orders/7", "32", "CPU µs per request"),
    ("/orders/7", "32", "p50"),
    ("/orders/7", "32", "p99"),
    ("/orders/7", "1", "p50"),
]:
    values = {
        arm: [float(r[metric]) for r in sorted(rows, key=lambda r: int(r["round"]))
              if (r["arm"], r["path"], r["connections"]) == (arm, path, connections)]
        for arm in ARMS
    }
    print(f"{path}, {connections} connections, {metric}")
    for arm in ARMS:
        v = values[arm]
        paired = [100 * (x / base - 1) for x, base in zip(v, values[BASE[arm]])]
        note = "" if arm == BASE[arm] else (
            f"{statistics.median(paired):+6.1f}% [{min(paired):+.1f} to {max(paired):+.1f}]  p={p_value(v, values[BASE[arm]]):.3f}"
        )
        print(f"  {arm:15} {statistics.median(v):10.3f}  [{min(v):.3f} to {max(v):.3f}]  {note}")
    print()
print("spans received per request sent (traced arms)")
for arm in [a for a in ARMS if a != "off" and a not in BASE.values()]:
    for path in ["/hello", "/orders/7"]:
        for c in ["32", "1"]:
            got = [int(r["spans"]) / int(r["requests"]) for r in rows if (r["arm"], r["path"], r["connections"]) == (arm, path, c)]
            print(f"  {arm:12} {path:10} {c:>2} connections  {statistics.median(got):.2f}")
