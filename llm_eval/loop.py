"""Continuous evaluation — the whole point of the POC.

Runs the evaluation pass on a fixed interval, forever. Each pass pushes a fresh
set of samples to otel-lgtm, so Grafana shows quality/safety/fairness *over
time* and drift accumulates across runs.

    python -m llm_eval.loop                 # default 300s interval
    LLM_EVAL_INTERVAL=60 python -m llm_eval.loop

For a production cadence, prefer the Kubernetes CronJob in k8s/cronjob.yaml;
this in-process loop is the simplest way to watch the dashboard fill locally.
"""
from __future__ import annotations

import os
import time

from .config import load_config
from .runner import run_once


def main() -> None:
    cfg = load_config()
    interval = int(os.getenv("LLM_EVAL_INTERVAL", "300"))
    print(f"Continuous eval every {interval}s. Ctrl-C to stop.")
    while True:
        start = time.monotonic()
        try:
            run_once(cfg)
        except Exception as exc:  # keep the loop alive across transient failures
            print(f"[loop] run failed: {exc!r}")
        time.sleep(max(1.0, interval - (time.monotonic() - start)))


if __name__ == "__main__":
    main()
