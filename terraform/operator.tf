# Grafana Operator: reconciles Grafana Cloud from Kubernetes resources. Terraform installs the
# operator and its credentials; Argo CD (gitops/grafana) supplies the resources it reconciles.
resource "kubernetes_namespace_v1" "grafana_operator" {
  metadata { name = "grafana-operator" }
  depends_on = [data.aws_eks_cluster.this]
}

resource "kubernetes_secret_v1" "grafana_cloud_credentials" {
  metadata {
    name      = "grafana-cloud-credentials"
    namespace = kubernetes_namespace_v1.grafana_operator.metadata[0].name
  }
  data = { token = grafana_cloud_stack_service_account_token.operator.key }
}

# Contact-point address lives only here (and in state), never in Git.
resource "kubernetes_secret_v1" "grafana_contact_email" {
  metadata {
    name      = "grafana-contact-email"
    namespace = kubernetes_namespace_v1.grafana_operator.metadata[0].name
  }
  data = { addresses = var.alert_email }
}

resource "helm_release" "grafana_operator" {
  name       = "grafana-operator"
  namespace  = kubernetes_namespace_v1.grafana_operator.metadata[0].name
  repository = "oci://ghcr.io/grafana/helm-charts"
  chart      = "grafana-operator"
  version    = "5.26.0" # CRD schemas in gitops/grafana were validated against this version
}
