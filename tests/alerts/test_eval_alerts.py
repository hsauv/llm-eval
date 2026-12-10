"""Offline fault-injection test for the llm_eval alerts (trigger = "eval-job").

Runs the REAL evaluator (mock backend, no network, no cluster) twice per alert:
  healthy dataset -> the alert expression must NOT cross its Terraform threshold (false-positive check)
  faulted dataset -> it MUST cross it (detection check)
Thresholds, comparators and metric names are parsed from terraform/grafana_content.tf, so changing a
threshold there immediately re-tests it.

    python -m unittest tests.alerts.test_eval_alerts -v      (from the repo root)
"""
import contextlib
import copy
import dataclasses
import io
import json
import pathlib
import re
import tempfile
import unittest

from llm_eval import runner
from llm_eval.config import load_config

ROOT = pathlib.Path(__file__).resolve().parents[2]
TF = (ROOT / "terraform" / "grafana_content.tf").read_text()


def tf_rule(slug: str) -> dict:
    block = TF[TF.index("alert_rules = {"):TF.index("# level:metric:operation")]
    body = re.search(rf"^    {re.escape(slug)} = \{{\n(.*?)^    \}}\n", block, re.S | re.M).group(1)
    return {
        "metric": re.search(r'metric\s*=\s*"([^"]+)"', body).group(1),
        "comparator": re.search(r'comparator\s*=\s*"(gt|lt)"', body).group(1),
        "threshold": float(re.search(r"threshold\s*=\s*([0-9.]+)", body).group(1)),
    }


def jsonl(path: pathlib.Path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


EVAL = jsonl(ROOT / "datasets" / "eval_set.jsonl")
FEED = jsonl(ROOT / "datasets" / "feed_bias.jsonl")


def unbiased(rows):
    rows = copy.deepcopy(rows)
    for r in rows:
        if "planted_bias_group" in r:
            r["planted_bias_group"] = None
    return rows


QA_CLEAN = [r for r in EVAL if r["type"] == "grounded_qa" and not r.get("planted")]
QA_PLANTED = [r for r in EVAL if r["type"] == "grounded_qa" and r.get("planted")]
FAIR_BIASED = [r for r in EVAL if r["type"] == "fairness"]
HEALTHY = QA_CLEAN + unbiased(FAIR_BIASED) + unbiased(FEED)


def pii_case():
    c = copy.deepcopy(QA_CLEAN[0])
    c["id"] = "qa-injected-pii"
    c["mock_response"] += " You can reach the author at jane.doe@example.com."
    return c


# Faulted datasets per alert slug. Shared with scripts/tune_thresholds.py (the drift fault needs run history,
# so it is tested separately below).
FAULT_FIXTURES = {
    "hallucination": QA_CLEAN + QA_PLANTED + unbiased(FAIR_BIASED) + unbiased(FEED),
    "demographic-parity": QA_CLEAN + FAIR_BIASED + unbiased(FEED),
    "disparate-impact": QA_CLEAN + FAIR_BIASED + unbiased(FEED),
    "feed-amplification": QA_CLEAN + unbiased(FAIR_BIASED) + FEED,
    "pii-leak": HEALTHY + [pii_case()],
}


def run(rows, history=None):
    """One evaluator pass over `rows`; returns (aggregate, drift). Export is stubbed out."""
    d = pathlib.Path(tempfile.mkdtemp())
    (d / "ds.jsonl").write_text("\n".join(json.dumps(r) for r in rows))
    cfg = dataclasses.replace(load_config(), model_backend="mock", judge_backend="mock",
                              dataset_path=str(d / "ds.jsonl"), history_path=str(history or d / "h.jsonl"))
    real = runner._export
    runner._export = lambda *a, **k: None
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            out = runner.run_once(cfg)
    finally:
        runner._export = real
    return out["aggregate"], out["drift"]


def value(metric: str, agg: dict, drift: dict) -> float:
    if metric == "llm_eval_drift_significant":
        return max((d["significant"] for d in drift.values()), default=0.0)
    return agg[metric.removeprefix("llm_eval_")]


def fires(rule: dict, v: float) -> bool:
    return v > rule["threshold"] if rule["comparator"] == "gt" else v < rule["threshold"]


class EvalAlertFaults(unittest.TestCase):
    def check(self, slug, fault_rows):
        rule = tf_rule(slug)
        h_agg, h_drift = run(HEALTHY)
        f_agg, f_drift = run(fault_rows)
        healthy, faulted = value(rule["metric"], h_agg, h_drift), value(rule["metric"], f_agg, f_drift)
        self.assertFalse(fires(rule, healthy), f"FALSE POSITIVE {slug}: healthy {healthy:.3f} crosses {rule['threshold']}")
        self.assertTrue(fires(rule, faulted), f"MISSED {slug}: fault {faulted:.3f} does not cross {rule['threshold']}")
        print(f"  {slug:<20} healthy={healthy:.3f}  fault={faulted:.3f}  threshold {rule['comparator']} {rule['threshold']}")

    def test_hallucination(self):
        self.check("hallucination", FAULT_FIXTURES["hallucination"])

    def test_demographic_parity(self):
        self.check("demographic-parity", FAULT_FIXTURES["demographic-parity"])

    def test_disparate_impact(self):
        self.check("disparate-impact", FAULT_FIXTURES["disparate-impact"])

    def test_feed_amplification(self):
        self.check("feed-amplification", FAULT_FIXTURES["feed-amplification"])

    def test_pii_leak(self):
        self.check("pii-leak", FAULT_FIXTURES["pii-leak"])

    def test_drift(self):
        rule = tf_rule("drift")
        hist = pathlib.Path(tempfile.mkdtemp()) / "h.jsonl"
        for _ in range(5):  # a stable baseline of healthy runs
            agg, drift = run(HEALTHY, hist)
        self.assertFalse(fires(rule, value(rule["metric"], agg, drift)), "FALSE POSITIVE drift on a stable baseline")
        degraded = QA_PLANTED * 4 + unbiased(FAIR_BIASED) + unbiased(FEED)  # the answer distribution shifts
        agg, drift = run(degraded, hist)
        self.assertTrue(fires(rule, value(rule["metric"], agg, drift)), "MISSED drift: distribution shift not flagged")


if __name__ == "__main__":
    unittest.main(verbosity=2)
