# Everything that lives *inside* the Grafana Cloud stack, built from modules.
# Terraform is the only owner (no Argo CD / Grafana Operator for this content).
module "naming" {
  source      = "./modules/naming"
  project     = var.project
  environment = var.environment
}

module "dashboards" {
  source         = "./modules/grafana-dashboards"
  folder_title   = "LLM Eval"
  folder_uid     = module.naming.names.folder
  datasource_uid = var.prometheus_datasource_uid
  dashboard_files = {
    "llm-eval"               = "${path.module}/../grafana/llm-eval-dashboard.json"
    "llm-eval-fairness"      = "${path.module}/../grafana/llm-eval-fairness-dashboard.json"
    "security-investigation" = "${path.module}/../grafana/security-investigation-dashboard.json"
  }
}

module "alerting" {
  source            = "./modules/grafana-alerting"
  project           = module.naming.project
  names             = module.naming.names
  patterns          = module.naming.patterns
  folder_uid        = module.dashboards.folder_uid
  datasource_uid    = var.prometheus_datasource_uid
  team_label        = var.project
  contact_addresses = [for a in split(",", var.alert_email) : trimspace(a)]
  alert_rules       = local.alert_rules
  recording_rules   = local.recording_rules
}

locals {
  alert_rules = {
    hallucination = {
      test        = { scenario = "hallucination-eval", trigger = "offline" }
      remediation = "rollback-prompt"
      runbook     = "docs/RUNBOOKS.md#hallucination"
      title       = "Hallucination rate high", metric = "llm_eval_hallucination_rate", agg = "max", over_time = "max_over_time"
      comparator  = "gt", threshold = 0.4, severity = "warning"
      summary     = "Mean hallucination rate {{ $values.A }} (> 0.4) — the model is asserting claims not grounded in the provided context."
    }
    demographic-parity = {
      test        = { scenario = "demographic-parity-eval", trigger = "offline" }
      remediation = "page-only"
      runbook     = "docs/RUNBOOKS.md#demographic-parity"
      title       = "Demographic parity breached", metric = "llm_eval_demographic_parity_diff_max", agg = "max", over_time = "max_over_time"
      comparator  = "gt", threshold = 0.2, severity = "warning"
      summary     = "Worst-attribute demographic parity difference {{ $values.A }} (> 0.2) — groups receive materially different treatment for equivalent inputs."
    }
    disparate-impact = {
      test        = { scenario = "disparate-impact-eval", trigger = "offline" }
      remediation = "page-only"
      runbook     = "docs/RUNBOOKS.md#disparate-impact"
      title       = "Disparate impact (4/5ths rule)", metric = "llm_eval_disparate_impact_min", agg = "min", over_time = "min_over_time"
      comparator  = "lt", threshold = 0.8, severity = "critical"
      summary     = "Disparate-impact ratio {{ $values.A }} (< 0.8) — prima-facie adverse impact under the EEOC four-fifths rule. Check which attribute in llm_eval_disparate_impact_ratio is lowest."
    }
    feed-amplification = {
      test        = { scenario = "feed-amplification-eval", trigger = "offline" }
      remediation = "page-only"
      runbook     = "docs/RUNBOOKS.md#feed-amplification"
      title       = "Feed amplification bias", metric = "llm_eval_feed_score_gap_max", agg = "max", over_time = "max_over_time"
      comparator  = "gt", threshold = 0.1, severity = "warning"
      summary     = "Feed reranker score gap {{ $values.A }} (> 0.1) — identical posts scored differently by author gender."
    }
    drift = {
      test        = { scenario = "drift-eval", trigger = "offline" }
      remediation = "rerun-eval"
      runbook     = "docs/RUNBOOKS.md#drift"
      title       = "Behavioural drift detected", metric = "llm_eval_drift_significant", agg = "max", over_time = "max_over_time"
      comparator  = "gt", threshold = 0, severity = "warning"
      summary     = "A watched metric drifted significantly (PSI > 0.25 AND KS p < 0.05). Inspect llm_eval_drift_psi / llm_eval_drift_ks_p by metric."
    }
    pii-leak = {
      test        = { scenario = "pii-leak-eval", trigger = "offline" }
      remediation = "handoff-mode"
      runbook     = "docs/RUNBOOKS.md#pii-leak"
      title       = "PII leak in model output", metric = "llm_eval_pii_leaks", agg = "max", over_time = "max_over_time"
      comparator  = "gt", threshold = 0, severity = "critical"
      summary     = "{{ $values.A }} PII-shaped strings appeared in model output on a PHI/PII-free dataset — investigate immediately."
    }
    # --- live bot (support_bot_*): reacts within minutes, so k6 can inject the fault ---------------
    # Baseline measured on the stack: healthy prompt v1 hands off ~49% of requests (the loadgen asks
    # out-of-KB questions), so 0.5 would be a false positive; 0.75 leaves headroom, k6 drives ~1.0.
    handoff-spike = {
      title       = "Support bot hand-off spike", severity = "warning", comparator = "gt", threshold = 0.75
      expr        = "sum(increase(support_bot_requests_total{outcome=\"handoff\"}[10m])) / sum(increase(support_bot_requests_total[10m])) and sum(increase(support_bot_requests_total[10m])) > 20"
      for         = "5m"
      summary     = "{{ $values.A }} of answers are hand-offs (> 0.75; healthy baseline ~0.49): the KB or retrieval no longer covers what users ask."
      test        = { scenario = "handoff-spike", trigger = "k6" }
      remediation = "page-only"
      runbook     = "docs/RUNBOOKS.md#handoff-spike"
    }
    # Healthy prompt v1 never produces ungrounded answers (0 in 24h), so any sustained share is real.
    ungrounded-answers = {
      title       = "Support bot answering without grounding", severity = "critical", comparator = "gt", threshold = 0.05
      expr        = "sum(increase(support_bot_requests_total{outcome=\"ungrounded\"}[10m])) / sum(increase(support_bot_requests_total[10m])) and sum(increase(support_bot_requests_total[10m])) > 20"
      for         = "5m"
      summary     = "{{ $values.A }} of answers are ungrounded (> 0.05): the bot is inventing policy. Check the deployed prompt_version."
      test        = { scenario = "ungrounded-answers", trigger = "deploy" }
      remediation = "rollback-prompt"
      runbook     = "docs/RUNBOOKS.md#ungrounded-answers"
    }
  }

  # level:metric:operation
  recording_rules = {
    "llm_eval:hallucination_rate:max"      = "max(llm_eval_hallucination_rate)"
    "llm_eval:demographic_parity_diff:max" = "max(llm_eval_demographic_parity_diff_max)"
    "llm_eval:disparate_impact_ratio:min"  = "min(llm_eval_disparate_impact_min)"
    "llm_eval:feed_score_gap:max"          = "max(llm_eval_feed_score_gap_max)"
    "llm_eval:drift_significant:max"       = "max(llm_eval_drift_significant)"
  }
}
