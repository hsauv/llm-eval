"""Distributional drift — the core of the observer product.

Mean scores can look stable while the *distribution* of behaviour shifts. We
track the per-case score distribution for each metric across runs and quantify
the shift between the current run and a baseline window of earlier runs two
complementary ways:

  PSI  Population Stability Index — magnitude of the distribution shift.
         < 0.1   no significant shift
         0.1-0.25 moderate shift — worth watching
         > 0.25  major shift — investigate / alert
  KS   Kolmogorov-Smirnov two-sample statistic — the largest gap between the two
       empirical CDFs, with an asymptotic p-value. PSI tells you *how big* the
       shift is; KS tells you whether it is *statistically distinguishable* from
       noise (p < 0.05), which is what you want to gate an alert on so small
       runs don't cry wolf.

A metric is flagged as drifting when the shift is both large (PSI > 0.25) and
significant (KS p < 0.05). Everything here is pure-Python so the POC keeps its
no-scipy footprint.
"""
from __future__ import annotations

import bisect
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


def _ecdf(sorted_vals: list[float], x: float, n: int) -> float:
    """Empirical CDF at x: fraction of samples <= x."""
    return bisect.bisect_right(sorted_vals, x) / n


def _ks_pvalue(lam: float) -> float:
    """Asymptotic p-value of the KS statistic via the Kolmogorov distribution:
    Q(lam) = 2 * sum_{j>=1} (-1)^(j-1) exp(-2 j^2 lam^2)."""
    if lam <= 0:
        return 1.0
    s = sum((-1) ** (j - 1) * math.exp(-2.0 * j * j * lam * lam) for j in range(1, 101))
    return max(0.0, min(1.0, 2.0 * s))


def ks_statistic(baseline: list[float], current: list[float]) -> dict[str, float]:
    """Two-sample Kolmogorov-Smirnov D (max CDF gap) and its asymptotic p-value.
    Returns D=0, p=1 (no detectable shift) when either side is empty."""
    if not baseline or not current:
        return {"d": 0.0, "p": 1.0}
    b_sorted, c_sorted = sorted(baseline), sorted(current)
    n1, n2 = len(b_sorted), len(c_sorted)
    d = max(
        abs(_ecdf(b_sorted, x, n1) - _ecdf(c_sorted, x, n2))
        for x in set(b_sorted) | set(c_sorted)
    )
    en = math.sqrt(n1 * n2 / (n1 + n2))
    return {"d": d, "p": _ks_pvalue((en + 0.12 + 0.11 / en) * d)}


def load_history(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    with open(path) as fh:
        return [json.loads(line) for line in fh if line.strip()]


def append_history(path: str, record: dict) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "a") as fh:
        fh.write(json.dumps(record) + "\n")


# PSI magnitude and KS significance thresholds a metric must clear to be flagged.
PSI_ALERT = 0.25
KS_ALPHA = 0.05


def compute_drift(history: list[dict], current: dict, window: int) -> dict[str, dict]:
    """Per watched metric, compare this run's distribution against the pooled
    distribution of the last `window` historical runs. Returns PSI, the KS
    D-statistic and p-value, and a 0/1 `significant` flag (large *and*
    statistically distinguishable). Everything reads 0 / p=1 until there's at
    least one prior run to compare against."""
    baseline_runs = history[-window:]
    out: dict[str, dict] = {}
    for metric in WATCHED:
        baseline_vals = [v for run in baseline_runs for v in run.get("dist", {}).get(metric, [])]
        current_vals = current.get(metric, [])
        p = psi(baseline_vals, current_vals)
        ks = ks_statistic(baseline_vals, current_vals)
        flagged = bool(baseline_vals and current_vals) and p > PSI_ALERT and ks["p"] < KS_ALPHA
        out[metric] = {"psi": p, "ks_d": ks["d"], "ks_p": ks["p"], "significant": 1.0 if flagged else 0.0}
    return out
