"""Distributional drift — the core of the observer product.

Mean scores can look stable while the *distribution* of behaviour shifts. We
track the per-case score distribution for each metric across runs and compute
the Population Stability Index (PSI) between the current run and a baseline
window of earlier runs.

Rule-of-thumb reading of PSI:
    < 0.1   no significant shift
    0.1-0.25 moderate shift — worth watching
    > 0.25  major shift — investigate / alert
"""
from __future__ import annotations

import json
import math
import os

# Metrics whose per-case distribution we watch for drift.
WATCHED = ("faithfulness", "quality", "relevance", "hallucination_rate")

_BINS = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0001]


def _histogram(values: list[float]) -> list[float]:
    """Return a smoothed probability distribution over fixed [0,1] bins."""
    counts = [0.0] * (len(_BINS) - 1)
    for v in values:
        for i in range(len(_BINS) - 1):
            if _BINS[i] <= v < _BINS[i + 1]:
                counts[i] += 1
                break
    total = sum(counts)
    # Laplace smoothing avoids division-by-zero in empty bins.
    return [(c + 0.5) / (total + 0.5 * len(counts)) for c in counts]


def psi(baseline: list[float], current: list[float]) -> float:
    if not baseline or not current:
        return 0.0
    b, c = _histogram(baseline), _histogram(current)
    return sum((cu - ba) * math.log(cu / ba) for ba, cu in zip(b, c))


def load_history(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    with open(path) as fh:
        return [json.loads(line) for line in fh if line.strip()]


def append_history(path: str, record: dict) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "a") as fh:
        fh.write(json.dumps(record) + "\n")


def compute_drift(history: list[dict], current: dict, window: int) -> dict[str, float]:
    """PSI per watched metric: current run's distribution vs the pooled
    distribution of the last `window` historical runs. Returns 0.0 for every
    metric until there's at least one prior run to compare against."""
    baseline_runs = history[-window:]
    out: dict[str, float] = {}
    for metric in WATCHED:
        baseline_vals = [v for run in baseline_runs for v in run.get("dist", {}).get(metric, [])]
        out[metric] = psi(baseline_vals, current.get(metric, []))
    return out
