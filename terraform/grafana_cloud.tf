data "grafana_cloud_stack" "this" {
  provider = grafana.cloud
  slug     = var.grafana_stack_slug
}

locals {
  cloud_region = var.grafana_cloud_region != "" ? var.grafana_cloud_region : data.grafana_cloud_stack.this.region_slug
}

# Identity the Grafana Operator uses to manage folders, dashboards, alert rules, contact points and
# the notification policy. Admin is required for notification policies; scope it down if you drop those.
resource "grafana_cloud_stack_service_account" "operator" {
  provider   = grafana.cloud
  stack_slug = var.grafana_stack_slug
  name       = "${var.name}-grafana-operator"
  role       = "Admin"
}

resource "grafana_cloud_stack_service_account_token" "operator" {
  provider           = grafana.cloud
  stack_slug         = var.grafana_stack_slug
  service_account_id = grafana_cloud_stack_service_account.operator.id
  name               = "${var.name}-grafana-operator"
}

# Token Terraform uses to manage Fleet Management pipelines/collectors.
resource "grafana_cloud_access_policy" "terraform_fleet" {
  provider     = grafana.cloud
  region       = local.cloud_region
  name         = "${var.name}-tf-fleet"
  display_name = "${var.name} terraform fleet-management"
  scopes       = ["fleet-management:read", "fleet-management:write"]

  realm {
    type       = "stack"
    identifier = data.grafana_cloud_stack.this.id
  }
}

resource "grafana_cloud_access_policy_token" "terraform_fleet" {
  provider         = grafana.cloud
  region           = local.cloud_region
  access_policy_id = grafana_cloud_access_policy.terraform_fleet.policy_id
  name             = "${var.name}-tf-fleet"
}

# Token the in-cluster Alloy uses: ship metrics/logs/traces/OTLP and poll Fleet Management.
resource "grafana_cloud_access_policy" "alloy" {
  provider     = grafana.cloud
  region       = local.cloud_region
  name         = "${var.name}-alloy"
  display_name = "${var.name} alloy"
  scopes       = ["metrics:write", "logs:write", "traces:write", "fleet-management:read"]

  realm {
    type       = "stack"
    identifier = data.grafana_cloud_stack.this.id
  }
}

resource "grafana_cloud_access_policy_token" "alloy" {
  provider         = grafana.cloud
  region           = local.cloud_region
  access_policy_id = grafana_cloud_access_policy.alloy.policy_id
  name             = "${var.name}-alloy"
}

# Dedicated, least-privilege identity for Argo CD → Grafana deploy annotations.
resource "grafana_cloud_stack_service_account" "argocd" {
  provider   = grafana.cloud
  stack_slug = var.grafana_stack_slug
  name       = "${var.name}-argocd"
  role       = "Editor"
}

resource "grafana_cloud_stack_service_account_token" "argocd" {
  provider           = grafana.cloud
  stack_slug         = var.grafana_stack_slug
  service_account_id = grafana_cloud_stack_service_account.argocd.id
  name               = "${var.name}-argocd"
}
