# Central, remotely-managed attributes for this cluster's collector. Pipelines target
# collectors by matching these (plus the local attributes set in alloy.tf).
resource "grafana_fleet_management_collector" "cluster" {
  id = var.name
  remote_attributes = {
    env  = "poc"
    role = "llm-eval"
  }
}

# Kubernetes/cAdvisor + Alloy self metrics → Grafana Cloud Prometheus.
resource "grafana_fleet_management_pipeline" "k8s_metrics" {
  name     = "${var.name}-k8s-metrics"
  contents = file("${path.module}/alloy/k8s-metrics.alloy")
  matchers = ["platform=\"eks\""]
  enabled  = true
}

# In-cluster OTLP receiver for the llm-eval CronJob → Grafana Cloud OTLP gateway.
resource "grafana_fleet_management_pipeline" "llm_eval_otlp" {
  name     = "${var.name}-llm-eval-otlp"
  contents = file("${path.module}/alloy/llm-eval-otlp.alloy")
  matchers = ["role=\"llm-eval\""]
  enabled  = true
}
