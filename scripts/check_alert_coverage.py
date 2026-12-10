#!/usr/bin/env python3
"""Every alert must be backed by a test, and every k6 scenario must point at a real alert.

Reads terraform/grafana_content.tf (rule slug, test scenario, trigger, remediation, runbook) and
tests/alerts/scenarios/*.json. Exit 1 on: missing scenario file for a `k6` alert, scenario whose
alert_uid is not a rule, runbook anchor missing from docs/RUNBOOKS.md. Alerts with trigger `offline` need a test in
tests/alerts/test_eval_alerts.py. Alerts triggered by `deploy`
or `eval-job` are listed as "not automated yet" (warning), never silently ignored.

    python scripts/check_alert_coverage.py
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
tf = (ROOT / "terraform" / "grafana_content.tf").read_text()
project = re.search(r'variable "project".*?default\s*=\s*"([^"]+)"', (ROOT / "terraform" / "variables.tf").read_text(), re.S).group(1)

# Isolate `alert_rules = { ... }` then split on top-level `slug = {`.
block = tf[tf.index("alert_rules = {") + len("alert_rules = {"): tf.index("# level:metric:operation")]
rules = {}
for m in re.finditer(r"^    ([a-z][a-z0-9-]*) = \{\n(.*?)^    \}\n", block, re.S | re.M):
    body = m.group(2)
    g = lambda key: (re.search(key + r'\s*=\s*"([^"]+)"', body) or [None, None])[1]
    t = re.search(r'test\s*=\s*\{\s*scenario\s*=\s*"([^"]+)",\s*trigger\s*=\s*"([^"]+)"', body)
    rules[m.group(1)] = {"scenario": t.group(1) if t else None, "trigger": t.group(2) if t else None,
                          "remediation": g("remediation"), "runbook": g("runbook")}

errors, warnings = [], []
scenarios = {p.stem: json.loads(p.read_text()) for p in (ROOT / "tests" / "alerts" / "scenarios").glob("*.json")}
runbook_text = (ROOT / "docs" / "RUNBOOKS.md").read_text() if (ROOT / "docs" / "RUNBOOKS.md").exists() else ""
anchors = {re.sub(r"[^a-z0-9 -]", "", h.lower()).strip().replace(" ", "-") for h in re.findall(r"^#+\s+(.*)$", runbook_text, re.M)}

for slug, r in rules.items():
    if not r["scenario"]:
        errors.append(f"{slug}: no test = {{scenario, trigger}}")
        continue
    if r["trigger"] == "k6":
        sc = scenarios.get(r["scenario"])
        if not sc:
            errors.append(f"{slug}: trigger=k6 but tests/alerts/scenarios/{r['scenario']}.json is missing")
        elif sc["alert_uid"] != f"{project}-{slug}":
            errors.append(f"{slug}: scenario alert_uid {sc['alert_uid']!r} != {project}-{slug}")
    elif r["trigger"] == "offline":
        src = (ROOT / "tests" / "alerts" / "test_eval_alerts.py").read_text()
        if f'"{slug}"' not in src:
            errors.append(f"{slug}: trigger=offline but tests/alerts/test_eval_alerts.py has no test for it")
    else:
        warnings.append(f"{slug}: test trigger '{r['trigger']}' is not automated yet (no k6 scenario)")
    anchor = (r["runbook"] or "").split("#")[-1]
    if anchor not in anchors:
        errors.append(f"{slug}: runbook anchor '#{anchor}' not found in docs/RUNBOOKS.md")

for name, sc in scenarios.items():
    if not any(r["scenario"] == name for r in rules.values()):
        errors.append(f"scenario {name}.json has no alert referencing it")

for e in errors:
    print("ERROR  ", e)
for w in warnings:
    print("WARN   ", w)
print(f"{len(rules)} alert(s), {sum(1 for r in rules.values() if r['trigger'] == 'k6')} live (k6), {sum(1 for r in rules.values() if r['trigger'] == 'offline')} offline, {len(errors)} error(s)")
sys.exit(1 if errors else 0)
