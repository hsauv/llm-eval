# ─── AWS ───
variable "aws_region" {
  type    = string
  default = "eu-west-1"
}

variable "name" {
  description = "Name prefix for every AWS resource and the Fleet Management collector id."
  type        = string
  default     = "llm-eval-poc"
}

variable "kubernetes_version" {
  description = "EKS version. Check `aws eks describe-cluster-versions` for what is in standard support."
  type        = string
  default     = "1.34"
}

variable "node_instance_types" {
  type    = list(string)
  default = ["t3.large"]
}

variable "node_desired_size" {
  type    = number
  default = 2
}

variable "api_allowed_cidrs" {
  description = "CIDRs allowed to reach the public EKS API endpoint. Restrict this to your IP/VPN."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "existing_cluster_name" {
  description = "Name of an EKS cluster you already created (e.g. in the console). When set, Terraform creates NO VPC/EKS and only deploys onto it. Leave empty to build a new cluster."
  type        = string
  default     = ""
}

variable "persist_drift_history" {
  description = "Keep drift history on an EBS volume (needs the aws-ebs-csi-driver addon on the cluster). false = emptyDir, so drift has no baseline across CronJob runs."
  type        = bool
  default     = true
}

variable "storage_provisioner" {
  description = "CSI provisioner for the drift-history volume. EKS Auto Mode: ebs.csi.eks.amazonaws.com. Standard EKS with the EBS CSI addon: ebs.csi.aws.com."
  type        = string
  default     = "ebs.csi.aws.com"
}

# ─── Grafana Cloud ───
variable "grafana_stack_slug" {
  description = "Slug of the Grafana Cloud stack (the <slug> in <slug>.grafana.net)."
  type        = string
}

variable "grafana_cloud_region" {
  description = "Override the stack's region slug for access policies. Empty = read it from the stack (recommended; e.g. aws-eu-west-3-0)."
  type        = string
  default     = ""
}

variable "grafana_cloud_bootstrap_token" {
  description = <<-EOT
    Cloud access policy token used ONLY to bootstrap. Needs scopes: stacks:read,
    stack-service-accounts:write, accesspolicies:read/write/delete. Create it by hand in
    Grafana Cloud → Administration → Cloud access policies. Pass via TF_VAR_, never commit.
  EOT
  type        = string
  sensitive   = true
}

variable "grafana_otlp_endpoint" {
  description = "OTLP gateway URL from Connections → OpenTelemetry (e.g. https://otlp-gateway-prod-eu-west-2.grafana.net/otlp)."
  type        = string
}

variable "alert_email" {
  description = "Comma-separated addresses alerts are sent to. Set via TF_VAR/tfvars (gitignored); never committed."
  type        = string
  sensitive   = true
}

variable "project" {
  description = "Project slug used by the naming convention (modules/naming). Lowercase kebab-case."
  type        = string
  default     = "llm-eval"
}

variable "environment" {
  description = "Environment slug used by the naming convention: poc, dev, prod."
  type        = string
  default     = "poc"
}

variable "prometheus_datasource_uid" {
  description = "UID of the stack's managed Prometheus datasource."
  type        = string
  default     = "grafanacloud-prom"
}

# ─── llm-eval workload ───
variable "llm_eval_dataset_version" {
  description = "Label stamped on every metric; bump it when you change the dataset."
  type        = string
  default     = "v1"
}

variable "llm_eval_schedule" {
  type    = string
  default = "*/15 * * * *"
}

variable "llm_eval_model_backend" {
  type    = string
  default = "http" # audit the deployed support-bot; use mock for a self-contained run
}

variable "llm_eval_judge_backend" {
  type    = string
  default = "mock"
}

variable "anthropic_api_key" {
  description = "Only for *_BACKEND=anthropic. NOTE: it lands in Terraform state — use an encrypted remote backend."
  type        = string
  default     = ""
  sensitive   = true
}

# ─── GitOps / demo ───
variable "gitops_repo_url" {
  description = "Git repo Argo CD watches (path gitops/support-bot). HTTPS URL."
  type        = string
  default     = "https://github.com/hsauv/llm-eval.git"
}

variable "gitops_repo_revision" {
  type    = string
  default = "main"
}

variable "gitops_repo_token" {
  description = "Read-only token, ONLY if the repo is private (Argo CD cannot clone it otherwise). Lands in state."
  type        = string
  default     = ""
  sensitive   = true
}

variable "llm_eval_dataset" {
  type    = string
  default = "datasets/support_bot.jsonl"
}

variable "llm_eval_http_url" {
  description = "Service the http backend audits."
  type        = string
  default     = "http://support-bot.support-bot.svc.cluster.local:8080"
}
