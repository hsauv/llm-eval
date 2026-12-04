# Build from the repo root:  docker buildx build -f support_bot/Dockerfile .
FROM python:3.11-slim
WORKDIR /app
RUN pip install --no-cache-dir opentelemetry-sdk>=1.27.0 opentelemetry-exporter-otlp-proto-http>=1.27.0
COPY support_bot ./support_bot
USER 10001
EXPOSE 8080
CMD ["python", "-m", "support_bot.app"]
