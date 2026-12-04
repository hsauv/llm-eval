# GitOps: Argo CD watches gitops/support-bot in the repo and keeps the cluster in sync.
# On every successful, healthy sync it posts a "deploy" annotation to Grafana (tag: argocd),
# which is what lets the demo connect a metric regression to the exact commit.

resource "kubernetes_namespace_v1" "argocd" {
  metadata { name = "argocd" }
  depends_on = [data.aws_eks_cluster.this]
}

locals {
  argocd_app = {
    apiVersion = "argoproj.io/v1alpha1"
    kind       = "Application"
    metadata   = { name = "support-bot", namespace = "argocd" }
    spec = {
      project     = "default"
      destination = { server = "https://kubernetes.default.svc", namespace = "support-bot" }
      source = {
        repoURL        = var.gitops_repo_url
        targetRevision = var.gitops_repo_revision
        path           = "gitops/support-bot"
      }
      syncPolicy = {
        automated   = { prune = true, selfHeal = true }
        syncOptions = ["CreateNamespace=true"]
      }
    }
  }
}

locals {
  argocd_grafana_app = {
    apiVersion = "argoproj.io/v1alpha1"
    kind       = "Application"
    metadata   = { name = "grafana-cloud", namespace = "argocd" }
    spec = {
      project     = "default"
      destination = { server = "https://kubernetes.default.svc", namespace = "grafana-operator" }
      source = {
        repoURL        = var.gitops_repo_url
        targetRevision = var.gitops_repo_revision
        path           = "gitops/grafana"
      }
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
  version    = "~> 8.0"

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

    extraObjects = [local.argocd_app, local.argocd_grafana_app]
  })]
}
