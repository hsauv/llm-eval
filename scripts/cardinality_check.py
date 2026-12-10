#!/usr/bin/env python3
"""Metrics cardinality check against observability/cardinality-budgets.yaml.

    python scripts/cardinality_check.py              # static: label keys used in code vs the contract
    python scripts/cardinality_check.py --live       # + live series counts via gcx (read-only)
    python scripts/cardinality_check.py --live --json

Exit code 1 when a hard violation is found (forbidden label, over budget), so it can gate CI.
Static mode needs only PyYAML. Live mode shells out to `gcx metrics query` and degrades to a
warning if gcx is not logged in.
"""
import argparse
import ast
import json
import pathlib
import subprocess
import sys

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
CONTRACT = yaml.safe_load((ROOT / "observability" / "cardinality-budgets.yaml").read_text())
FORBIDDEN = set(CONTRACT["forbidden_labels"])
PREFIXES = tuple(CONTRACT["prefixes"])


def _dict_keys(node: ast.AST) -> set[str]:
    if isinstance(node, ast.Dict):
        return {k.value for k in node.keys if isinstance(k, ast.Constant) and isinstance(k.value, str)}
    return set()


def static_findings() -> list[dict]:
    """Collect label keys passed as attrs to m.record(...) and OTel .add/.record(..., labels)."""
    out = []
    for path in sorted(ROOT.glob("llm_eval/*.py")) + sorted(ROOT.glob("support_bot/*.py")):
        tree = ast.parse(path.read_text())
        assigned: dict[str, list[tuple[int, set[str]]]] = {}  # name -> [(lineno, keys)]
        instruments: dict[str, str] = {}  # REQUESTS -> "support_bot.requests"
        for n in ast.walk(tree):
            if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
                assigned.setdefault(n.targets[0].id, []).append((n.lineno, _dict_keys(n.value)))
                v = n.value
                if (isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute) and v.func.attr.startswith("create_")
                        and v.args and isinstance(v.args[0], ast.Constant)):
                    instruments[n.targets[0].id] = v.args[0].value.replace(".", "_")
        for n in ast.walk(tree):
            if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in {"record", "add"}):
                continue
            metric = n.args[0].value if n.args and isinstance(n.args[0], ast.Constant) else None
            if not isinstance(metric, str):
                metric = instruments.get(n.func.value.id) if isinstance(n.func.value, ast.Name) else None
            arg = n.args[-1] if n.args else None
            keys = _dict_keys(arg) if arg is not None else set()
            if isinstance(arg, ast.Name):
                prior = [k for ln, k in assigned.get(arg.id, []) if ln < n.lineno]
                keys = prior[-1] if prior else set()  # nearest assignment before the call
            if keys:
                out.append({"file": f"{path.relative_to(ROOT)}:{n.lineno}", "metric": metric, "labels": sorted(keys)})
    return out


def norm(name: str) -> str:
    """OTel exports support_bot.requests as support_bot_requests_total, histograms add unit/_bucket."""
    for suf in ("_bucket", "_count", "_sum", "_total", "_milliseconds"):
        name = name.removesuffix(suf)
    return name


def lookup(name: str) -> dict:
    for k, v in CONTRACT["metrics"].items():
        if norm(k) == norm(name):
            return v
    return {}


def check_static() -> tuple[list[str], list[str]]:
    errors, warnings = [], []
    for f in static_findings():
        bad = FORBIDDEN & set(f["labels"])
        if bad:
            errors.append(f"{f['file']}: forbidden label(s) {sorted(bad)} on {f['metric'] or 'metric'}")
        entry = lookup(f["metric"]) if f["metric"] else {}
        if entry:
            extra = set(f["labels"]) - set(entry.get("labels", []))
            if extra:
                errors.append(f"{f['file']}: {f['metric']} uses undeclared label(s) {sorted(extra)}; add to the contract with a bound")
        elif f["metric"] and f["metric"].startswith(PREFIXES):
            warnings.append(f"{f['file']}: {f['metric']} labels {f['labels']} have no explicit entry in the contract")
    return errors, warnings


def gcx(expr: str) -> list[dict]:
    r = subprocess.run(["gcx", "metrics", "query", expr, "-o", "json"], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError((r.stdout or r.stderr).strip()[:300])
    data = json.loads(r.stdout)
    return data.get("data", {}).get("result", data if isinstance(data, list) else [])


def check_live() -> tuple[list[str], list[str], dict]:
    errors, warnings, counts = [], [], {}
    sel = "|".join(p + ".*" for p in PREFIXES)
    try:
        for s in gcx(f'count by (__name__) ({{__name__=~"{sel}"}})'):
            counts[s["metric"]["__name__"]] = int(float(s["value"][1]))
        labels = gcx(f'count by (__name__) (count by (__name__, job) ({{__name__=~"{sel}"}}))')  # smoke: query works
        del labels
    except Exception as e:  # not logged in, offline, ...
        return errors, [f"live check skipped: {e}"], counts
    for name, n in sorted(counts.items(), key=lambda kv: -kv[1]):
        budget = lookup(name).get("budget", CONTRACT["default_budget"])
        if n > budget:
            errors.append(f"{name}: {n} active series > budget {budget}")
        elif n > 0.8 * budget:
            warnings.append(f"{name}: {n} active series is >80% of budget {budget}")
    return errors, warnings, counts


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--live", action="store_true")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    errors, warnings = check_static()
    counts: dict = {}
    if a.live:
        e, w, counts = check_live()
        errors += e
        warnings += w
    if a.json:
        print(json.dumps({"errors": errors, "warnings": warnings, "series": counts}, indent=2))
    else:
        for line in errors:
            print("ERROR  ", line)
        for line in warnings:
            print("WARN   ", line)
        if counts:
            print("series:", ", ".join(f"{k}={v}" for k, v in sorted(counts.items(), key=lambda kv: -kv[1])[:10]))
        print(f"{len(errors)} error(s), {len(warnings)} warning(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
