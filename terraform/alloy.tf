resource "kubernetes_namespace_v1" "monitoring" {
  metadata { name = "monitoring" }
  depends_on = [module.eks]
}

# Credentials exposed to Alloy as env vars; fleet pipelines read them with sys.env().
resource "kubernetes_secret_v1" "alloy" {
  metadata {
    name      = "alloy-grafana-cloud"
    namespace = kubernetes_namespace_v1.monitoring.metadata[0].name
  }
  data = {
    GCLOUD_TOKEN         = grafana_cloud_access_policy_token.alloy.token
    GCLOUD_INSTANCE_ID   = data.grafana_cloud_stack.this.id # OTLP gateway user = stack id
    GCLOUD_OTLP_ENDPOINT = var.grafana_otlp_endpoint
    GCLOUD_PROM_USER     = data.grafana_cloud_stack.this.prometheus_user_id
    GCLOUD_PROM_PUSH_URL = "${data.grafana_cloud_stack.this.prometheus_url}/api/prom/push"
    FM_USER              = data.grafana_cloud_stack.this.fleet_management_user_id
    FM_TOKEN             = grafana_cloud_access_policy_token.alloy.token
    CLUSTER_NAME         = var.name
  }
}

# Alloy ships with ONLY a remotecfg block. Everything it actually does is delivered
# from Grafana Cloud Fleet Management (see fleet.tf) — that is the fleet-management point.
resource "helm_release" "alloy" {
  name       = "alloy"
  namespace  = kubernetes_namespace_v1.monitoring.metadata[0].name
  repository = "https://grafana.github.io/helm-charts"
  chart      = "alloy"
  version    = "~> 1.0"

  values = [yamlencode({
    controller = { type = "deployment", replicas = 1 } # 1 replica: avoids duplicate scrapes
    alloy = {
      configMap = {
        content = <<-ALLOY
          remotecfg {
            url            = "${data.grafana_cloud_stack.this.fleet_management_url}"
            id             = sys.env("CLUSTER_NAME")
            poll_frequency = "60s"
            basic_auth {
              username = sys.env("FM_USER")
              password = sys.env("FM_TOKEN")
            }
            attributes = {
              "platform" = "eks",
              "cluster"  = sys.env("CLUSTER_NAME"),
            }
          }
        ALLOY
      }
      envFrom    = [{ secretRef = { name = kubernetes_secret_v1.alloy.metadata[0].name } }]
      extraPorts = [{ name = "otlp-http", port = 4318, targetPort = 4318, protocol = "TCP" }]
    }
  })]

  depends_on = [module.eks]
}
