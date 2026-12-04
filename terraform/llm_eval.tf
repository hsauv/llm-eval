resource "kubernetes_namespace_v1" "llm_eval" {
  metadata { name = "llm-eval" }
  depends_on = [module.eks]
}

# No image build: the evaluator ships as ConfigMaps built from the repo and runs on the stock
# python image (dependencies pinned, installed at start). Editing llm_eval/ or the dataset and
# running `terraform apply` updates what the next CronJob run executes.
resource "kubernetes_config_map_v1" "llm_eval_code" {
  metadata {
    name      = "llm-eval-code"
    namespace = kubernetes_namespace_v1.llm_eval.metadata[0].name
  }
  data = { for f in fileset("${path.module}/../llm_eval", "*.py") : f => file("${path.module}/../llm_eval/${f}") }
}

resource "kubernetes_config_map_v1" "llm_eval_datasets" {
  metadata {
    name      = "llm-eval-datasets"
    namespace = kubernetes_namespace_v1.llm_eval.metadata[0].name
  }
  data = { for f in fileset("${path.module}/../datasets", "*.jsonl") : f => file("${path.module}/../datasets/${f}") }
}

resource "kubernetes_secret_v1" "llm_eval" {
  metadata {
    name      = "llm-eval-secrets"
    namespace = kubernetes_namespace_v1.llm_eval.metadata[0].name
  }
  data = { ANTHROPIC_API_KEY = var.anthropic_api_key }
}

# Persists drift history across CronJob runs (fixes the "empty baseline every pod" problem).
resource "kubernetes_persistent_volume_claim_v1" "state" {
  count = var.persist_drift_history ? 1 : 0

  metadata {
    name      = "llm-eval-state"
    namespace = kubernetes_namespace_v1.llm_eval.metadata[0].name
  }
  spec {
    access_modes       = ["ReadWriteOnce"]
    storage_class_name = kubernetes_storage_class_v1.gp3[0].metadata[0].name
    resources { requests = { storage = "1Gi" } }
  }
  wait_until_bound = false # WaitForFirstConsumer: binds when the first Job pod schedules
}

resource "kubernetes_cron_job_v1" "llm_eval" {
  metadata {
    name      = "llm-eval"
    namespace = kubernetes_namespace_v1.llm_eval.metadata[0].name
    labels    = { app = "llm-eval" }
  }
  spec {
    schedule                      = var.llm_eval_schedule
    concurrency_policy            = "Forbid"
    successful_jobs_history_limit = 3
    failed_jobs_history_limit     = 3

    job_template {
      metadata {}
      spec {
        backoff_limit = 1
        template {
          metadata { labels = { app = "llm-eval" } }
          spec {
            restart_policy = "Never"
            security_context {
              run_as_non_root = true
              run_as_user     = 10001
              run_as_group    = 10001
              fs_group        = 10001
            }
            container {
              name        = "llm-eval"
              image       = "python:3.12-slim"
              working_dir = "/app"
              command = [
                "sh", "-c",
                "pip install --no-cache-dir --quiet --target /tmp/pylib requests==2.34.2 opentelemetry-sdk==1.45.3 opentelemetry-exporter-otlp-proto-http==1.45.3 && exec python -m llm_eval.runner",
              ]
              env {
                name  = "PYTHONPATH"
                value = "/app:/tmp/pylib"
              }
              env {
                name  = "HOME"
                value = "/tmp"
              }
              env {
                name  = "PIP_DISABLE_PIP_VERSION_CHECK"
                value = "1"
              }

              env {
                name  = "LLM_EVAL_MODEL_BACKEND"
                value = var.llm_eval_model_backend
              }
              env {
                name  = "LLM_EVAL_JUDGE_BACKEND"
                value = var.llm_eval_judge_backend
              }
              env {
                name  = "LLM_EVAL_DATASET"
                value = var.llm_eval_dataset
              }
              env {
                name  = "LLM_EVAL_HTTP_URL"
                value = var.llm_eval_http_url
              }
              env {
                name  = "LLM_EVAL_METRICS_BACKEND"
                value = "otlp"
              }
              env {
                name  = "OTEL_EXPORTER_OTLP_ENDPOINT"
                value = "http://alloy.monitoring.svc.cluster.local:4318"
              }
              env {
                name  = "LLM_EVAL_HISTORY"
                value = "/app/.state/history.jsonl"
              }
              env {
                name  = "LLM_EVAL_DATASET_VERSION"
                value = var.llm_eval_dataset_version
              }
              env {
                name = "ANTHROPIC_API_KEY"
                value_from {
                  secret_key_ref {
                    name     = kubernetes_secret_v1.llm_eval.metadata[0].name
                    key      = "ANTHROPIC_API_KEY"
                    optional = true
                  }
                }
              }
              volume_mount {
                name       = "state"
                mount_path = "/app/.state"
              }
              volume_mount {
                name       = "code"
                mount_path = "/app/llm_eval"
                read_only  = true
              }
              volume_mount {
                name       = "datasets"
                mount_path = "/app/datasets"
                read_only  = true
              }
              resources {
                requests = { cpu = "100m", memory = "256Mi" }
                limits   = { cpu = "1", memory = "512Mi" }
              }
            }
            volume {
              name = "code"
              config_map { name = kubernetes_config_map_v1.llm_eval_code.metadata[0].name }
            }
            volume {
              name = "datasets"
              config_map { name = kubernetes_config_map_v1.llm_eval_datasets.metadata[0].name }
            }
            volume {
              name = "state"
              dynamic "persistent_volume_claim" {
                for_each = kubernetes_persistent_volume_claim_v1.state
                content { claim_name = persistent_volume_claim.value.metadata[0].name }
              }
              dynamic "empty_dir" {
                for_each = var.persist_drift_history ? [] : [1]
                content {}
              }
            }
          }
        }
      }
    }
  }

  depends_on = [helm_release.alloy]
}
