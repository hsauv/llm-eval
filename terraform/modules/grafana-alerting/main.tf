# Alert rules, recording rules, contact point and notification policy.
# Rules are data (a map), not hand-written blocks, so every rule has the same shape, uid scheme and
# lookback behaviour. Names come from modules/naming.
terraform {
  required_providers {
    grafana = { source = "grafana/grafana" }
  }
}

variable "project" { type = string }

variable "names" {
  description = "naming module output `names`"
  type        = map(string)
}

variable "patterns" {
  description = "naming module output `patterns`"
  type        = map(string)
}

variable "folder_uid" { type = string }
variable "datasource_uid" { type = string }
variable "team_label" { type = string }

variable "alert_interval_seconds" {
  type    = number
  default = 300
}

variable "lookback" {
  description = "Range selector for *_over_time. Must exceed the evaluator push interval (15m) so gauges don't flap to NoData."
  type        = string
  default     = "20m"
}

variable "alert_rules" {
  description = "slug => threshold rule: agg(over_time(metric[lookback])) <comparator> threshold"
  type = map(object({
    title      = string
    metric     = string
    agg        = string
    over_time  = string
    comparator = string # gt | lt
    threshold  = number
    severity   = string
    summary    = string
  }))
  validation {
    condition = alltrue([
      for k, r in var.alert_rules :
      can(regex(var.patterns.slug, k)) && can(regex(var.patterns.severity, r.severity)) && contains(["gt", "lt"], r.comparator)
    ])
    error_message = "alert rule slugs must be kebab-case, severity info|warning|critical, comparator gt|lt."
  }
}

variable "recording_rules" {
  description = "recorded metric name (level:metric:operation) => PromQL"
  type        = map(string)
  validation {
    condition     = alltrue([for m in keys(var.recording_rules) : can(regex("^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$", m))])
    error_message = "recording rule names must follow level:metric:operation."
  }
}

variable "contact_addresses" {
  type      = list(string)
  sensitive = true
}

resource "grafana_rule_group" "alerts" {
  name             = var.names.alert_group
  folder_uid       = var.folder_uid
  interval_seconds = var.alert_interval_seconds

  dynamic "rule" {
    for_each = var.alert_rules
    content {
      uid            = "${var.project}-${rule.key}"
      name           = rule.value.title
      condition      = "C"
      for            = "0s"
      no_data_state  = "NoData"
      exec_err_state = "Error"
      labels         = { team = var.team_label, severity = rule.value.severity }
      annotations    = { summary = rule.value.summary }

      data {
        ref_id         = "A"
        datasource_uid = var.datasource_uid
        relative_time_range {
          from = 900
          to   = 0
        }
        model = jsonencode({
          refId   = "A"
          instant = true
          expr    = "${rule.value.agg}(${rule.value.over_time}(${rule.value.metric}[${var.lookback}]))"
        })
      }
      data {
        ref_id         = "C"
        datasource_uid = "__expr__"
        relative_time_range {
          from = 0
          to   = 0
        }
        model = jsonencode({
          refId      = "C"
          type       = "threshold"
          expression = "A"
          datasource = { type = "__expr__", uid = "__expr__" }
          conditions = [{ evaluator = { type = rule.value.comparator, params = [rule.value.threshold] } }]
        })
      }
    }
  }
}

resource "grafana_rule_group" "recording" {
  name             = var.names.recording_group
  folder_uid       = var.folder_uid
  interval_seconds = 60

  dynamic "rule" {
    for_each = var.recording_rules
    content {
      name           = "record ${rule.key}"
      condition      = "A"
      for            = "0s"
      no_data_state  = "NoData"
      exec_err_state = "Error"
      record {
        metric                = rule.key
        from                  = "A"
        target_datasource_uid = var.datasource_uid
      }
      data {
        ref_id         = "A"
        datasource_uid = var.datasource_uid
        relative_time_range {
          from = 600
          to   = 0
        }
        model = jsonencode({ refId = "A", instant = true, expr = rule.value })
      }
    }
  }
}

resource "grafana_contact_point" "email" {
  name = var.names.contact_point
  email {
    addresses = var.contact_addresses
  }
}

# Replaces the stack's root policy: use a dedicated POC stack.
resource "grafana_notification_policy" "root" {
  contact_point   = grafana_contact_point.email.name
  group_by        = ["alertname"]
  group_wait      = "30s"
  group_interval  = "5m"
  repeat_interval = "4h"
}

output "alert_group" { value = grafana_rule_group.alerts.name }
output "recording_group" { value = grafana_rule_group.recording.name }
