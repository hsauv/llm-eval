"""HTTP service + OpenTelemetry instrumentation (traces, metrics, trace-correlated logs).

    POST /ask   {"question": "..."}  ->  {"answer", "outcome", "context", "top_k", "prompt_version"}
    GET  /healthz

Telemetry goes to OTEL_EXPORTER_OTLP_ENDPOINT (the in-cluster Alloy). Unset = no export.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from opentelemetry import metrics, trace
from opentelemetry.trace import SpanKind
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from . import bot

SETTINGS = bot.settings()


def _setup_telemetry() -> None:
    resource = Resource.create({
        "service.name": "support-bot",
        "service.version": SETTINGS["prompt_version"],
        "deployment.environment": os.getenv("BOT_ENV", "poc"),
        "bot.top_k": str(SETTINGS["top_k"]),
        "bot.context_chars": str(SETTINGS["context_chars"]),
    })
    tp, readers = TracerProvider(resource=resource), []
    if os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT"):
        from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
        tp.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        readers.append(PeriodicExportingMetricReader(OTLPMetricExporter(), export_interval_millis=15_000))
    trace.set_tracer_provider(tp)
    metrics.set_meter_provider(MeterProvider(resource=resource, metric_readers=readers))


_setup_telemetry()
tracer = trace.get_tracer("support_bot")
meter = metrics.get_meter("support_bot")
REQUESTS = meter.create_counter("support_bot.requests", description="Questions answered, by outcome")
DURATION = meter.create_histogram("support_bot.request.duration", unit="ms")
CHUNKS = meter.create_histogram("support_bot.retrieved_chunks", description="Chunks retrieved per question")

logging.basicConfig(stream=sys.stdout, level=logging.INFO, format="%(message)s")
log = logging.getLogger("support_bot")


def answer(question: str) -> dict:
    t0 = time.monotonic()
    # SERVER/CLIENT span kinds matter: Application Observability derives its RED metrics and
    # service graph from them (INTERNAL spans are ignored).
    with tracer.start_as_current_span("POST /ask", kind=SpanKind.SERVER) as span:
        span.set_attribute("http.request.method", "POST")
        span.set_attribute("http.route", "/ask")
        span.set_attribute("http.response.status_code", 200)
        span.set_attribute("bot.top_k", SETTINGS["top_k"])
        span.set_attribute("bot.prompt_version", SETTINGS["prompt_version"])
        span.set_attribute("bot.context_chars", SETTINGS["context_chars"])
        with tracer.start_as_current_span("retrieve") as rs:
            time.sleep(0.015 * SETTINGS["top_k"])  # more context = slower, as in real vector search + prompt size
            chunks = bot.truncate(bot.retrieve(question, SETTINGS["top_k"]), SETTINGS["context_chars"])
            rs.set_attribute("retrieval.chunks", len(chunks))
            rs.set_attribute("retrieval.ids", ",".join(c["id"] for c in chunks))
        with tracer.start_as_current_span("generate", kind=SpanKind.CLIENT) as gs:
            gs.set_attribute("peer.service", "llm-provider")  # shows as a node in the service graph
            time.sleep(0.05 + 0.03 * len(chunks))  # token cost scales with context length
            text, outcome = bot.generate(question, chunks, SETTINGS["prompt_version"])
            gs.set_attribute("generation.outcome", outcome)
        span.set_attribute("bot.outcome", outcome)
        ms = (time.monotonic() - t0) * 1000
        labels = {"outcome": outcome, "prompt_version": SETTINGS["prompt_version"], "top_k": str(SETTINGS["top_k"])}
        REQUESTS.add(1, labels)
        DURATION.record(ms, labels)
        CHUNKS.record(len(chunks), labels)
        ctx = span.get_span_context()
        log.info(json.dumps({
            "msg": "ask", "outcome": outcome, "chunks": len(chunks), "ms": round(ms, 1),
            "trace_id": format(ctx.trace_id, "032x"), "span_id": format(ctx.span_id, "016x"),
        }))
    return {
        "answer": text, "outcome": outcome,
        "context": "\n".join(c["text"] for c in chunks),
        **{k: SETTINGS[k] for k in ("top_k", "context_chars", "prompt_version")},
    }


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict) -> None:
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):  # noqa: N802
        self._send(200, {"status": "ok", **SETTINGS}) if self.path == "/healthz" else self._send(404, {})

    def do_POST(self):  # noqa: N802
        if self.path != "/ask":
            return self._send(404, {})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            question = str(body["question"])[:1000]
        except (KeyError, ValueError):
            return self._send(400, {"error": "expected JSON {\"question\": \"...\"}"})
        self._send(200, answer(question))

    def log_message(self, *_):  # access log is replaced by the structured one above
        pass


def main() -> None:
    port = int(os.getenv("PORT", "8080"))
    log.info(json.dumps({"msg": "start", "port": port, **SETTINGS}))
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
