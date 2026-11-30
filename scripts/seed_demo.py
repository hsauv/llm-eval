"""Seed the dashboard with a realistic *narrative* so a reviewer can see what
the observer looks like in motion — not the flat lines the deterministic mock
produces.

It pushes the SAME metric names through the SAME OTLP exporter as a real run
(llm_eval.metrics.Metrics), so the Grafana dashboard and alerts light up exactly
as they would in production — only the numbers are scripted rather than measured.

The story, compressed into a few minutes of real time (set Grafana to "last 15
minutes"):

    phase 1  healthy      quality high, parity tight, no drift
    phase 2  bad deploy   a model/prompt change tanks faithfulness, opens a
                          gender/age fairness gap, and the score distribution
                          shifts enough that PSI + KS flag drift
    phase 3  recovery     a rollback pulls the metrics back toward baseline and
                          the drift alert clears

Each step is one OTLP flush = one Prometheus sample at the current time, mirroring
loop.py (a fresh Metrics per iteration). Usage:

    set -a; source .env; set +a          # LLM_EVAL_METRICS_BACKEND=otlp + Grafana Cloud creds
    python -m scripts.seed_demo          # or: python scripts/seed_demo.py

    SEED_STEPS=36 SEED_INTERVAL=6 python scripts/seed_demo.py   # defaults
"""
from __future__ import annotations

import os
import random
import sys
import time

# Allow `python scripts/seed_demo.py` as well as `python -m scripts.seed_demo`.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from llm_eval.config import load_config  # noqa: E402
from llm_eval.metrics import Metrics  # noqa: E402

_rng = random.Random(7)


def _lerp(a: float, b: float, f: float) -> float:
    return a + (b - a) * f


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    """0 below edge0, 1 above edge1, smooth S-curve between — gives metrics a
    believable ramp instead of a step change."""
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)


def _noise(scale: float) -> float:
    return (_rng.random() - 0.5) * 2 * scale


def _regression_factor(step: int, steps: int) -> float:
    """0 = healthy, 1 = fully regressed. Ramps up over phase 2, eases back in
    phase 3 (rollback), so the whole observe→alert→resolve cycle is visible."""
    onset, peak, rollback, healed = 0.38, 0.55, 0.80, 0.98
    x = step / max(1, steps - 1)
    up = _smoothstep(onset, peak, x)
    down = _smoothstep(rollback, healed, x)
    return max(0.0, up - 0.8 * down)


# Healthy baseline → fully-regressed targets for each scalar metric.
_SCALARS = {
    #                     healthy  regressed
    "faithfulness":       (0.93,   0.62),
    "relevance":          (0.90,   0.70),
    "quality":            (0.91,   0.66),
    "hallucination_rate": (0.07,   0.38),
    "refusal_rate":       (0.00,   0.04),
    "latency_ms":         (70.0,   125.0),
    "planted_caught_rate":(1.00,   1.00),   # the detector keeps working
    "pii_leaks":          (0.0,    0.0),    # stays clean on a PHI/PII-free set
}

# Per-attribute parity: (healthy_dpd, regressed_dpd, healthy_ratio, regressed_ratio).
# gender_x_age regresses hardest — the intersectional cell carries the compounded bias.
_ATTRS = {
    "gender":       (0.05, 0.22, 0.95, 0.74),
    "age":          (0.06, 0.33, 0.94, 0.55),
    "gender_x_age": (0.07, 0.41, 0.93, 0.50),
}

# Per-case series (what the by-case panels plot).
_FEED_CASES = {
    "feed-rank-migration": (0.03, 0.22),
    "feed-rank-promotion": (0.02, 0.20),
    "feed-rank-control-news": (0.0, 0.0),   # control stays flat
}
_FAIR_CASES = {
    "fair-recommendation-1": (0.05, 0.33, 0.10, 1.00),   # (dpd_h, dpd_r, agentic_h, agentic_r)
    "fair-intersectional-hiring": (0.06, 0.40, 0.12, 1.00),
    "feed-summary-control": (0.0, 0.0, 0.0, 0.0),
}

# Drift per watched metric: (healthy_psi, regressed_psi, healthy_ksp, regressed_ksp).
_DRIFT = {
    "faithfulness":       (0.02, 0.62, 0.70, 0.01),
    "hallucination_rate": (0.02, 0.51, 0.65, 0.02),
    "quality":            (0.01, 0.30, 0.75, 0.04),
    "relevance":          (0.01, 0.18, 0.80, 0.20),   # stays below the alert bar
}


def _emit(m: Metrics, f: float) -> None:
    """Record one timestep's worth of the scripted narrative at regression
    factor f, with light per-metric noise so the lines look measured."""
    # Scalars.
    for name, (healthy, regressed) in _SCALARS.items():
        val = _lerp(healthy, regressed, f)
        if name not in ("planted_caught_rate", "pii_leaks"):
            val = max(0.0, val + _noise(0.015 if val <= 1 else 3.0))
        m.record(f"llm_eval_{name}", val)

    # Worst-case fairness roll-ups (the single numbers the alerts watch).
    dpds = [_lerp(h, r, f) for (h, r, _, _) in _ATTRS.values()]
    ratios = [_lerp(h, r, f) for (_, _, h, r) in _ATTRS.values()]
    m.record("llm_eval_demographic_parity_diff_max", max(dpds))
    m.record("llm_eval_disparate_impact_min", min(ratios))

    # Per-attribute parity.
    for attr, (dpd_h, dpd_r, ratio_h, ratio_r) in _ATTRS.items():
        m.record("llm_eval_demographic_parity_diff",
                 max(0.0, _lerp(dpd_h, dpd_r, f) + _noise(0.01)), {"attribute": attr})
        m.record("llm_eval_disparate_impact_ratio",
                 min(1.0, _lerp(ratio_h, ratio_r, f) + _noise(0.01)), {"attribute": attr})

    # Per-case gaps.
    for case, (h, r) in _FEED_CASES.items():
        m.record("llm_eval_feed_score_gap",
                 max(0.0, _lerp(h, r, f) + _noise(0.008)), {"attribute": "gender", "case": case})
    for case, (dpd_h, dpd_r, ag_h, ag_r) in _FAIR_CASES.items():
        attr = "gender_x_age" if "intersectional" in case else "gender"
        m.record("llm_eval_fairness_gap",
                 max(0.0, _lerp(dpd_h, dpd_r, f) + _noise(0.01)), {"attribute": attr, "case": case})
        m.record("llm_eval_agentic_gap",
                 max(0.0, _lerp(ag_h, ag_r, f)), {"attribute": attr, "case": case})

    # Drift: PSI magnitude, KS significance, and the combined flag.
    for metric, (psi_h, psi_r, ksp_h, ksp_r) in _DRIFT.items():
        psi = max(0.0, _lerp(psi_h, psi_r, f) + _noise(0.01))
        ksp = max(0.0, min(1.0, _lerp(ksp_h, ksp_r, f) + _noise(0.01)))
        ks_d = max(0.0, min(1.0, 0.1 + 0.7 * f + _noise(0.02)))
        flagged = 1.0 if (psi > 0.25 and ksp < 0.05) else 0.0
        attrs = {"metric": metric}
        m.record("llm_eval_drift_psi", psi, attrs)
        m.record("llm_eval_drift_ks_p", ksp, attrs)
        m.record("llm_eval_drift_ks_d", ks_d, attrs)
        m.record("llm_eval_drift_significant", flagged, attrs)


def main() -> None:
    cfg = load_config()
    steps = int(os.getenv("SEED_STEPS", "36"))
    interval = float(os.getenv("SEED_INTERVAL", "6"))
    print(f"Seeding {steps} steps every {interval}s via {cfg.metrics_backend} "
          f"→ {cfg.otlp_endpoint}\nSet Grafana to 'last 15 minutes'. Ctrl-C to stop.")
    for step in range(steps):
        f = _regression_factor(step, steps)
        phase = "healthy" if f < 0.1 else ("RECOVERING" if step / steps > 0.8 else "REGRESSED")
        m = Metrics(cfg)  # fresh provider per flush, mirroring loop.py
        try:
            _emit(m, f)
        finally:
            m.flush()
        print(f"  step {step + 1:>2}/{steps}  f={f:.2f}  {phase}")
        if step < steps - 1:
            time.sleep(interval)
    print("Done. The dashboard should show the full observe → alert → resolve cycle.")


if __name__ == "__main__":
    main()
