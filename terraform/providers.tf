provider "aws" {
  region = var.aws_region
  default_tags {
    tags = { project = var.name, managed-by = "terraform" }
  }
}

# Cloud-level provider: manages the stack's access policies and service account.
provider "grafana" {
  alias                     = "cloud"
  cloud_access_policy_token = var.grafana_cloud_bootstrap_token
}

# Default provider: stack-level content (folder, dashboards, alerting) and Fleet Management.
provider "grafana" {
  url                   = data.grafana_cloud_stack.this.url
  auth                  = grafana_cloud_stack_service_account_token.terraform.key
  fleet_management_url  = data.grafana_cloud_stack.this.fleet_management_url
  fleet_management_auth = "${data.grafana_cloud_stack.this.fleet_management_user_id}:${grafana_cloud_access_policy_token.terraform_fleet.token}"
}

locals {
  eks_exec = {
    api_version = "client.authentication.k8s.io/v1beta1"
    command     = "aws"
    args        = ["eks", "get-token", "--cluster-name", local.cluster_name, "--region", var.aws_region]
  }
}

provider "kubernetes" {
  host                   = data.aws_eks_cluster.this.endpoint
  cluster_ca_certificate = base64decode(data.aws_eks_cluster.this.certificate_authority[0].data)
  exec {
    api_version = local.eks_exec.api_version
    command     = local.eks_exec.command
    args        = local.eks_exec.args
  }
}

provider "helm" {
  kubernetes {
    host                   = data.aws_eks_cluster.this.endpoint
    cluster_ca_certificate = base64decode(data.aws_eks_cluster.this.certificate_authority[0].data)
    exec {
      api_version = local.eks_exec.api_version
      command     = local.eks_exec.command
      args        = local.eks_exec.args
    }
  }
}
