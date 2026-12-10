#!/usr/bin/env python3
"""Propose alert thresholds from data: live healthy history vs a known fault value.

For every alert in terraform/grafana_content.tf it computes
  healthy : the alert expression's worst value over a HEALTHY window on your stack (gcx, read-only),
            falling back to the offline healthy fixture when the stack has no data;
  fault   : the value the alert must catch (offline evaluator fixtures for llm_eval alerts,
            documented constants for the support_bot alerts / drift);
and reports whether the current threshold sits between them, with a suggested threshold.

    python scripts/tune_thresholds.py                   # last 6h as the healthy window
    python scripts/tune_thresholds.py --since 12h
    python scripts/tune_thresholds.py --apply           # rewrite flagged thresholds in the .tf (local edit only)

Never touches Grafana or AWS. --apply only edits terraform/grafana_content.tf in your working tree; review
the diff, run the tests, open a PR, and `terraform apply` after merge.
GUARD: the window must contain only healthy traffic; the script warns if non-v1 prompt traffic is in it.
"""
import argparse
import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
TF_PATH = ROOT / "terraform" / "grafana_content.tf"
LOOKBACK = "20m"  # must match the alerting module default

# Fault values that cannot be computed offline, with where they come from.
STATIC_FAULTS = {
    "handoff-spike": (0.97, "k6 scenario sends only out-of-KB questions (tests/alerts/scenarios/handoff-spike.json)"),
    "ungrounded-answers": (0.48, "measured on prompt v2 in production (about 48% of answers ungrounded)"),
    "drift": (1.0, "drift_significant is binary: 1 when PSI > 0.25 and KS p < 0.05"),
}


def parse_rules(text: str) -> dict:
    block = text[text.index("alert_rules = {") + len("alert_rules = {"):text.index("# level:metric:operation")]
    rules = {}
    for m in re.finditer(r"^    ([a-z][a-z0-9-]*) = \{\n(.*?)^    \}\n", block, re.S | re.M):
        body = m.group(2)

        def g(key):
            r = re.search(key + r'\s*=\s*"((?:[^"\\]|\\.)*)"', body)
            return r.group(1).replace('\\"', '"') if r else None

        rules[m.group(1)] = {
            "title": g("title"), "metric": g("metric"), "agg": g("agg"), "over_time": g("over_time"),
            "expr": g("expr"), "comparator": g("comparator"),
            "threshold": float(re.search(r"threshold\s*=\s*([0-9.]+)", body).group(1)),
        }
    return rules


def promql(rule: dict) -> str:
    return rule["expr"] or f"{rule['agg']}({rule['over_time']}({rule['metric']}[{LOOKBACK}]))"


def gcx(expr: str):
    r = subprocess.run(["gcx", "metrics", "query", expr, "-o", "json"], capture_output=True, text=True, timeout=90)
    if r.returncode != 0:
        raise RuntimeError((r.stdout or r.stderr).strip()[:200])
    res = json.loads(r.stdout)["data"]["result"]
    return float(res[0]["value"][1]) if res else None


def live_stats(rule: dict, window: str) -> dict:
    sub = f"({promql(rule)})[{window}:5m]"
    return {
        "max": gcx(f"max_over_time({sub})"), "min": gcx(f"min_over_time({sub})"),
        "p99": gcx(f"quantile_over_time(0.99, {sub})"), "points": gcx(f"count_over_time({sub})"),
    }


def offline_values(slug: str, rule: dict):
    """(healthy, fault) from the real evaluator on the mock backend, or None."""
    sys.path.insert(0, str(ROOT))
    try:
        from tests.alerts import test_eval_alerts as t
    except Exception:  # missing deps: live data only
        return None
    if slug not in t.FAULT_FIXTURES:
        return None
    h_agg, h_drift = t.run(t.HEALTHY)
    f_agg, f_drift = t.run(t.FAULT_FIXTURES[slug])
    return t.value(rule["metric"], h_agg, h_drift), t.value(rule["metric"], f_agg, f_drift)


def assess(rule: dict, healthy: float, fault: float) -> tuple[str, float | None]:
    thr, gt = rule["threshold"], rule["comparator"] == "gt"
    if (healthy >= fault) if gt else (healthy <= fault):
        return "NO SEPARATION: healthy is not on the safe side of the fault (contaminated window or an unusable signal); no suggestion", None
    bad = healthy > thr if gt else healthy < thr
    if bad:
        return "FALSE-POSITIVE RISK: healthy data already crosses the threshold", round(healthy + (fault - healthy) / 2, 2)
    misses = fault <= thr if gt else fault >= thr
    if misses:
        return "MISSES THE FAULT: fault value does not cross the threshold", round(healthy + (fault - healthy) / 2, 2)
    if healthy == thr:  # binary signal at 0: any breach is real
        return "OK (binary signal: any breach is real)", None
    pos = abs(thr - healthy) / abs(fault - healthy)
    if pos < 0.2 or pos > 0.8:
        return f"THIN MARGIN: threshold sits {pos:.0%} of the way from healthy to fault", round(healthy + (fault - healthy) / 2, 2)
    return f"OK: threshold sits {pos:.0%} of the way from healthy to fault", None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", default="6h", help="healthy window on the stack, e.g. 6h, 1d")
    ap.add_argument("--apply", action="store_true", help="rewrite flagged thresholds in the .tf (local edit only)")
    ap.add_argument("--force", action="store_true", help="allow --apply on a contaminated window (not recommended)")
    a = ap.parse_args()

    text = TF_PATH.read_text()
    rules = parse_rules(text)
    try:
        non_v1 = gcx(f'sum(increase(support_bot_requests_total{{prompt_version!="v1"}}[{a.since}]))')
        live_ok = True
    except Exception as e:
        print(f"WARN live data unavailable ({e}); using offline healthy values only")
        non_v1, live_ok = None, False
    contaminated = bool(non_v1 and non_v1 > 1)
    if contaminated:
        print(f"WARN the {a.since} window contains {non_v1:.0f} requests from non-v1 prompts: healthy stats are CONTAMINATED, "
              "verdicts below are advisory only and --apply is blocked. Wait for a clean window or use a shorter --since.\n")

    flagged = {}
    for slug, rule in rules.items():
        gt = rule["comparator"] == "gt"
        live = None
        if live_ok:
            try:
                live = live_stats(rule, a.since)
            except Exception as e:
                print(f"WARN {slug}: live query failed ({e})")
        off = offline_values(slug, rule)
        if slug in STATIC_FAULTS:
            fault, fsrc = STATIC_FAULTS[slug]
        elif off:
            fault, fsrc = off[1], "offline evaluator fixture"
        else:
            print(f"{slug:<20} no fault value available: skipped")
            continue
        if live and live["max"] is not None and live["points"] and live["points"] >= 3:
            healthy = live["max"] if gt else live["min"]
            hsrc = f"live {a.since}, {int(live['points'])} points, p99={live['p99']:.3f}"
        elif off:
            healthy, hsrc = off[0], "offline healthy fixture (stack has too little data)"
        else:
            print(f"{slug:<20} no healthy data: skipped")
            continue
        verdict, suggestion = assess(rule, healthy, fault)
        print(f"{slug:<20} {rule['comparator']} {rule['threshold']:<6} healthy={healthy:.3f} [{hsrc}]  fault={fault:.3f} [{fsrc}]")
        print(f"{'':<20} -> {verdict}" + (f"; suggest {suggestion}" if suggestion is not None else ""))
        if suggestion is not None and not verdict.startswith("OK"):
            flagged[slug] = suggestion

    if a.apply and flagged and contaminated and not a.force:
        print("\nRefusing --apply: the healthy window is contaminated. Nothing was changed.")
        return 2
    if a.apply and flagged:
        for slug, new in flagged.items():
            pat = re.compile(rf"(^    {re.escape(slug)} = \{{\n.*?threshold\s*=\s*)[0-9.]+", re.S | re.M)
            text = pat.sub(lambda m: m.group(1) + str(new), text, count=1)
        TF_PATH.write_text(text)
        print(f"\nApplied to {TF_PATH.relative_to(ROOT)}: {flagged}. Review `git diff`, run the tests, open a PR.")
    elif flagged:
        print(f"\n{len(flagged)} threshold(s) need attention: {flagged}. Re-run with --apply to edit the .tf locally.")
    else:
        print("\nAll thresholds sit between healthy and fault.")
    return 1 if flagged else 0


if __name__ == "__main__":
    sys.exit(main())
