# GitOps: Argo CD watches gitops/support-bot in the repo and keeps the cluster in sync.
# On every successful, healthy sync it posts a "deploy" annotation to Grafana (tag: argocd),
# which is what lets the demo connect a metric regression to the exact commit.

resource "kubernetes_namespace_v1" "argocd" {
  metadata { name = "argocd" }
  depends_on = [data.aws_eks_cluster.this]
}

locals {
  argocd_apps = {
    "support-bot" = {
      namespace   = "argocd"
      project     = "default"
      destination = { server = "https://kubernetes.default.svc", namespace = "support-bot" }
      source      = { repoURL = var.gitops_repo_url, targetRevision = var.gitops_repo_revision, path = "gitops/support-bot" }
      syncPolicy  = { automated = { prune = true, selfHeal = true }, syncOptions = ["CreateNamespace=true"] }
    }
    "grafana-cloud" = {
      namespace   = "argocd"
      project     = "default"
      destination = { server = "https://kubernetes.default.svc", namespace = "grafana-operator" }
      source      = { repoURL = var.gitops_repo_url, targetRevision = var.gitops_repo_revision, path = "gitops/grafana" }
      syncPolicy = {
        automated   = { prune = true, selfHeal = true }
        syncOptions = ["CreateNamespace=true"]
        retry       = { limit = 5, backoff = { duration = "20s", factor = 2, maxDuration = "3m" } }
      }
    }
  }
}

resource "helm_release" "argocd" {
  name       = "argocd"
  namespace  = kubernetes_namespace_v1.argocd.metadata[0].name
  repository = "https://argoproj.github.io/argo-helm"
  chart      = "argo-cd"
  version    = "8.6.4"

  values = [yamlencode({
    # Poll Git every 30s so the demo does not wait 3 minutes (a webhook is better in real life).
    configs = merge(
      {
        cm = {
          "timeout.reconciliation" = "30s"
          # gitops/support-bot builds a ConfigMap from ../../support_bot (shared source of truth).
          "kustomize.buildOptions" = "--load-restrictor LoadRestrictionsNone"
        }
      },
      var.gitops_repo_token == "" ? {} : {
        credentialTemplates = {
          repo = { url = var.gitops_repo_url, username = "git", password = var.gitops_repo_token }
        }
      }
    )

    notifications = {
      enabled = true
      secret  = { items = { "grafana-token" = grafana_cloud_stack_service_account_token.argocd.key } }
      notifiers = {
        "service.webhook.grafana" = <<-EOT
          url: ${data.grafana_cloud_stack.this.url}/api/annotations
          headers:
            - name: Authorization
              value: Bearer $grafana-token
            - name: Content-Type
              value: application/json
        EOT
      }
      templates = {
        "template.grafana-deploy" = <<-EOT
          webhook:
            grafana:
              method: POST
              body: |
                {"tags": ["argocd", "deploy", "{{.app.metadata.name}}"],
                 "text": "Argo CD deployed {{.app.metadata.name}} @ {{.app.status.sync.revision | trunc 7}}"}
        EOT
      }
      triggers = {
        "trigger.on-deployed" = <<-EOT
          - when: app.status.operationState.phase in ['Succeeded'] and app.status.health.status == 'Healthy'
            oncePer: app.status.sync.revision
            send: [grafana-deploy]
        EOT
      }
      subscriptions = [{ recipients = ["grafana"], triggers = ["on-deployed"] }]
    }

  })]
}

# Applications are a separate release: they need the CRDs that the argo-cd release installs.
resource "helm_release" "argocd_apps" {
  name       = "argocd-apps"
  namespace  = kubernetes_namespace_v1.argocd.metadata[0].name
  repository = "https://argoproj.github.io/argo-helm"
  chart      = "argocd-apps"
  version    = "2.0.10"

  values = [yamlencode({ applications = local.argocd_apps })]

  depends_on = [helm_release.argocd]
}
