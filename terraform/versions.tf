terraform {
  required_version = ">= 1.9"

  required_providers {
    aws        = { source = "hashicorp/aws", version = "~> 5.80" }
    grafana    = { source = "grafana/grafana", version = "~> 3.25" }
    helm       = { source = "hashicorp/helm", version = "~> 2.17" } # 2.x = block syntax
    kubernetes = { source = "hashicorp/kubernetes", version = "~> 2.35" }
  }

  # POC default is local state. For a team, switch to a remote backend, e.g.:
  # backend "s3" {
  #   bucket       = "<your-tfstate-bucket>"
  #   key          = "llm-eval-poc/terraform.tfstate"
  #   region       = "eu-west-1"
  #   use_lockfile = true
  # }
}
