# Single source of the naming convention. Every Grafana object built by Terraform takes its
# name/uid from here, so a name can be predicted and grepped.
#
#   prefix            <project>-<environment>              llm-eval-poc
#   object uid        <project>-<slug>                     llm-eval-hallucination   (stable across envs)
#   folder/group/...  <prefix>-<kind>                      llm-eval-poc-alerts
#   recording metric  <level>:<metric>:<operation>         llm_eval:hallucination_rate:max
#
# Rules (validated): lowercase letters, digits and single hyphens; starts with a letter.
variable "project" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9]*(-[a-z0-9]+)*$", var.project))
    error_message = "project must be lowercase kebab-case (letters, digits, single hyphens)."
  }
}

variable "environment" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9]*$", var.environment))
    error_message = "environment must be lowercase letters/digits (poc, dev, prod)."
  }
}

locals {
  prefix = "${var.project}-${var.environment}"
}

output "prefix" { value = local.prefix }
output "project" { value = var.project }

# <prefix>-<kind> names for container-like objects.
output "names" {
  value = {
    folder          = local.prefix
    alert_group     = "${local.prefix}-alerts"
    recording_group = "${local.prefix}-recording"
    contact_point   = "${local.prefix}-email"
  }
}

# Regexes the other modules validate their inputs against.
output "patterns" {
  value = {
    slug             = "^[a-z][a-z0-9]*(-[a-z0-9]+)*$"
    recording_metric = "^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$"
    severity         = "^(info|warning|critical)$"
  }
}
