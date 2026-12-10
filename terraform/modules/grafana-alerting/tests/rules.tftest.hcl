# Offline policy tests for the alert-rule contract (no Grafana needed): `terraform -chdir=terraform/modules/grafana-alerting test`
mock_provider "grafana" {}

variables {
  project           = "llm-eval"
  names             = { alert_group = "llm-eval-poc-alerts", recording_group = "llm-eval-poc-recording", contact_point = "llm-eval-poc-email" }
  patterns          = { slug = "^[a-z][a-z0-9]*(-[a-z0-9]+)*$", severity = "^(info|warning|critical)$" }
  folder_uid        = "f"
  datasource_uid    = "ds"
  team_label        = "llm-eval"
  contact_addresses = ["a@example.com"]
  recording_rules   = { "llm_eval:up:max" = "max(up)" } # the rule group needs >= 1 rule
  alert_rules = {
    ok = {
      title  = "ok", severity = "warning", comparator = "gt", threshold = 1, summary = "s"
      metric = "m", agg = "max", over_time = "max_over_time"
      test   = { scenario = "ok-scenario", trigger = "k6" }, remediation = "page-only", runbook = "docs/RUNBOOKS.md#ok"
    }
  }
}

run "valid_rule_plans" {
  command = plan
}

run "expr_rule_plans_without_metric" {
  command = plan
  variables {
    alert_rules = {
      ratio = {
        title = "t", severity = "warning", comparator = "gt", threshold = 1, summary = "s"
        expr  = "sum(a) / sum(b)"
        test  = { scenario = "x", trigger = "k6" }, remediation = "page-only", runbook = "docs/RUNBOOKS.md#x"
      }
    }
  }
}

run "rejects_unknown_trigger" {
  command = plan
  variables {
    alert_rules = {
      bad = {
        title  = "t", severity = "warning", comparator = "gt", threshold = 1, summary = "s"
        metric = "m", agg = "max", over_time = "max_over_time"
        test   = { scenario = "x", trigger = "manual" }, remediation = "page-only", runbook = "docs/RUNBOOKS.md#x"
      }
    }
  }
  expect_failures = [var.alert_rules]
}

run "rejects_unknown_remediation" {
  command = plan
  variables {
    alert_rules = {
      bad = {
        title  = "t", severity = "warning", comparator = "gt", threshold = 1, summary = "s"
        metric = "m", agg = "max", over_time = "max_over_time"
        test   = { scenario = "x", trigger = "k6" }, remediation = "reboot-everything", runbook = "docs/RUNBOOKS.md#x"
      }
    }
  }
  expect_failures = [var.alert_rules]
}

run "rejects_rule_without_query" {
  command = plan
  variables {
    alert_rules = {
      bad = {
        title = "t", severity = "warning", comparator = "gt", threshold = 1, summary = "s"
        test  = { scenario = "x", trigger = "k6" }, remediation = "page-only", runbook = "docs/RUNBOOKS.md#x"
      }
    }
  }
  expect_failures = [var.alert_rules]
}

run "rejects_bad_slug_and_severity" {
  command = plan
  variables {
    alert_rules = {
      "Bad_Slug" = {
        title  = "t", severity = "urgent", comparator = "gt", threshold = 1, summary = "s"
        metric = "m", agg = "max", over_time = "max_over_time"
        test   = { scenario = "x", trigger = "k6" }, remediation = "page-only", runbook = "docs/RUNBOOKS.md#x"
      }
    }
  }
  expect_failures = [var.alert_rules]
}
