# Kubernetes Monitoring + Application Observability, via Grafana's official k8s-monitoring chart.
#   cluster metrics (cAdvisor/kubelet/kube-state-metrics/node-exporter) -> Grafana Cloud Prometheus
#   pod logs + cluster events                                            -> Grafana Cloud Loki
#   OTLP receiver (+ k8sattributes, span metrics, host-info)             -> Grafana Cloud OTLP gateway
# Its collectors also register in Fleet Management (platform="kubernetes", env=poc).
# The Alloy in alloy.tf stays during migration; retire it (and the two pipelines in fleet.tf) once
# this one is verified.

locals {
  k8smon_collectors = {
    "alloy-metrics"   = ["clustered", "statefulset"]
    "alloy-singleton" = ["singleton"]
    "alloy-logs"      = ["filesystem-log-reader", "daemonset"]
    "alloy-receiver"  = ["deployment"]
  }

  k8smon_destinations = {
    "grafana-cloud-metrics" = data.grafana_cloud_stack.this.prometheus_user_id
    "grafana-cloud-logs"    = data.grafana_cloud_stack.this.logs_user_id
    "grafana-cloud-otlp"    = data.grafana_cloud_stack.this.id
  }

  k8smon_receiver_endpoint = "http://k8s-monitoring-alloy-receiver.${kubernetes_namespace_v1.monitoring.metadata[0].name}.svc.cluster.local:4318"
}

resource "helm_release" "k8s_monitoring" {
  name       = "k8s-monitoring"
  namespace  = kubernetes_namespace_v1.monitoring.metadata[0].name
  repository = "https://grafana.github.io/helm-charts"
  chart      = "k8s-monitoring"
  version    = "4.6.2"
  timeout    = 900

  values = [yamlencode({
    cluster = { name = var.name }

    destinations = {
      "grafana-cloud-metrics" = {
        type = "prometheus"
        url  = "${data.grafana_cloud_stack.this.prometheus_url}/api/prom/push"
        auth = { type = "basic" }
      }
      "grafana-cloud-logs" = {
        type = "loki"
        url  = "${data.grafana_cloud_stack.this.logs_url}/loki/api/v1/push"
        auth = { type = "basic" }
      }
      "grafana-cloud-otlp" = {
        type     = "otlp"
        protocol = "http"
        url      = var.grafana_otlp_endpoint
        auth     = { type = "basic" }
        metrics  = { enabled = true }
        logs     = { enabled = true }
        traces   = { enabled = true }
      }
    }

    clusterMetrics = { enabled = true, collector = "alloy-metrics", destinations = ["grafana-cloud-metrics"] }
    clusterEvents  = { enabled = true, collector = "alloy-singleton", destinations = ["grafana-cloud-logs"] }
    # Linux host metrics (node_*) from the node-exporter deployed below.
    hostMetrics = {
      enabled      = true
      collector    = "alloy-metrics"
      destinations = ["grafana-cloud-metrics"]
      linuxHosts   = { enabled = true, source = "node-exporter" }
    }
    podLogsViaLoki = { enabled = true, collector = "alloy-logs", destinations = ["grafana-cloud-logs"] }

    applicationObservability = {
      enabled      = true
      collector    = "alloy-receiver"
      destinations = ["grafana-cloud-otlp"]
      receivers    = { otlp = { http = { enabled = true, port = 4318 } } }
      connectors = {
        grafanaCloudMetrics = { enabled = true }
        spanMetrics         = { enabled = true }
      }
    }

    telemetryServices = {
      "kube-state-metrics" = { deploy = true }
      "node-exporter"      = { deploy = true }
    }

    collectors = {
      for name, presets in local.k8smon_collectors : name => {
        presets = presets
        alloy   = {}
        remoteConfig = {
          enabled         = true
          url             = data.grafana_cloud_stack.this.fleet_management_url
          auth            = { type = "basic" }
          extraAttributes = { env = "poc", stack = "k8s-monitoring" }
        }
      }
    }
  })]

  # Credentials never go through plain values: the chart renders them into its own Secrets.
  dynamic "set_sensitive" {
    for_each = local.k8smon_destinations
    content {
      name  = "destinations.${set_sensitive.key}.auth.password"
      value = grafana_cloud_access_policy_token.alloy.token
    }
  }
  dynamic "set" {
    for_each = local.k8smon_destinations
    content {
      name  = "destinations.${set.key}.auth.username"
      value = tostring(set.value)
      type  = "string"
    }
  }
  dynamic "set_sensitive" {
    for_each = local.k8smon_collectors
    content {
      name  = "collectors.${set_sensitive.key}.remoteConfig.auth.password"
      value = grafana_cloud_access_policy_token.alloy.token
    }
  }
  dynamic "set" {
    for_each = local.k8smon_collectors
    content {
      name  = "collectors.${set.key}.remoteConfig.auth.username"
      value = tostring(data.grafana_cloud_stack.this.fleet_management_user_id)
      type  = "string"
    }
  }
}
