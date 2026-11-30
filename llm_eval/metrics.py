"""Export eval scores as OTLP metrics into the otel-lgtm stack.

Each run sets a batch of gauges and force-flushes once. otel-lgtm's bundled
Prometheus stores each flush as a timestamped sample, so repeated runs become
the time series the Grafana dashboard plots.

Label cardinality is kept deliberately low (model, judge backend, dataset
version, and fixed dataset-case ids) so Prometheus stays healthy — the run id
is logged, never used as a label.

Backends:
    otlp    → push to OTEL_EXPORTER_OTLP_ENDPOINT (default otel-lgtm 4318)
    console → print metrics to stdout (offline check, no cluster required)
"""
from __future__ import annotations

from .config import Config


class Metrics:
    def __init__(self, cfg: Config):
        from opentelemetry.sdk.metrics import MeterProvider
        from opentelemetry.sdk.metrics.export import (
            ConsoleMetricExporter,
            PeriodicExportingMetricReader,
        )
        from opentelemetry.sdk.resources import Resource

        resource = Resource.create(
            {
                "service.name": "llm-eval",
                "llm_eval.model": cfg.model_name,
                "llm_eval.model_backend": cfg.model_backend,
                "llm_eval.judge_backend": cfg.judge_backend,
                "llm_eval.dataset_version": cfg.dataset_version,
            }
        )

        if cfg.metrics_backend == "otlp":
            from opentelemetry.exporter.otlp.proto.http.metric_exporter import (
                OTLPMetricExporter,
            )

            exporter = OTLPMetricExporter(
                endpoint=cfg.otlp_endpoint.rstrip("/") + "/v1/metrics"
            )
        else:
            exporter = ConsoleMetricExporter()

        # Large interval; we drive export explicitly via force_flush() at run end.
        self._reader = PeriodicExportingMetricReader(
            exporter, export_interval_millis=600_000
        )
        self._provider = MeterProvider(resource=resource, metric_readers=[self._reader])
        self._meter = self._provider.get_meter("llm_eval")
        self._gauges: dict = {}
        # Stable low-cardinality labels attached to every metric.
        self._base = {
            "model": cfg.model_name,
            "model_backend": cfg.model_backend,
            "judge_backend": cfg.judge_backend,
            "dataset_version": cfg.dataset_version,
        }

    def record(self, name: str, value: float, attrs: dict | None = None) -> None:
        if name not in self._gauges:
            self._gauges[name] = self._meter.create_gauge(name)
        self._gauges[name].set(float(value), {**self._base, **(attrs or {})})

    def flush(self) -> None:
        self._provider.force_flush()
        self._provider.shutdown()
