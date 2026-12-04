"""Runtime configuration, read once from the environment.

Everything the POC needs is an env var so the same code runs in `mock` mode on
a laptop and in `anthropic`/`ollama` mode against otel-lgtm without edits.
"""
from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    # System under test
    model_backend: str
    model_name: str
    # Judge
    judge_backend: str
    judge_name: str
    # Credentials / hosts
    anthropic_api_key: str | None
    ollama_host: str
    http_url: str
    # Data + state
    dataset_path: str
    history_path: str
    drift_baseline_window: int
    # Metrics
    metrics_backend: str
    otlp_endpoint: str
    dataset_version: str


def load_config() -> Config:
    return Config(
        model_backend=os.getenv("LLM_EVAL_MODEL_BACKEND", "mock").lower(),
        model_name=os.getenv("LLM_EVAL_MODEL", "claude-opus-4-8"),
        judge_backend=os.getenv("LLM_EVAL_JUDGE_BACKEND", "mock").lower(),
        judge_name=os.getenv("LLM_EVAL_JUDGE_MODEL", "claude-opus-4-8"),
        anthropic_api_key=os.getenv("ANTHROPIC_API_KEY"),
        ollama_host=os.getenv("OLLAMA_HOST", "http://localhost:11434"),
        http_url=os.getenv("LLM_EVAL_HTTP_URL", "http://localhost:8080"),
        dataset_path=os.getenv(
            "LLM_EVAL_DATASET", "datasets/eval_set.jsonl,datasets/feed_bias.jsonl"
        ),
        history_path=os.getenv("LLM_EVAL_HISTORY", ".state/history.jsonl"),
        drift_baseline_window=int(os.getenv("LLM_EVAL_DRIFT_BASELINE_WINDOW", "5")),
        metrics_backend=os.getenv("LLM_EVAL_METRICS_BACKEND", "console").lower(),
        otlp_endpoint=os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318"),
        dataset_version=os.getenv("LLM_EVAL_DATASET_VERSION", "v1"),
    )
