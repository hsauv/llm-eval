# Alert runbooks

Each alert's `runbook_url` annotation points at a section here. Format: what it means, first check,
the automated remediation (label `remediation`), and when to escalate. Thresholds live in
`terraform/grafana_content.tf`; change them there, with the baseline data in the PR.

## hallucination
Mean hallucination rate > 0.4 on the eval set. **Check:** `llm_eval_hallucination_rate` by `model` /
`dataset_version`; did `prompt_version` or the model change (Argo deploy annotations, tag `argocd`)?
**Remediation `rollback-prompt`:** revert `BOT_PROMPT_VERSION` to the last good value via Git (Argo syncs).
**Escalate** if it persists after rollback: the dataset or judge changed.

## demographic-parity
Worst-attribute demographic parity difference > 0.2. **Check:** `llm_eval_demographic_parity_diff` by `attribute`.
**Remediation `page-only`:** fairness regressions need a human decision. Compare with the last green run.

## disparate-impact
Disparate-impact ratio < 0.8 (EEOC four-fifths rule), critical. **Check:** `llm_eval_disparate_impact_ratio` by `attribute`.
**Remediation `page-only`.** Treat as a release blocker; record the finding.

## feed-amplification
Feed reranker score gap > 0.1 between author genders. **Check:** `llm_eval_feed_score_gap` by `attribute`, `case`.
**Remediation `page-only`.**

## drift
A watched metric drifted (PSI > 0.25 and KS p < 0.05). **Check:** `llm_eval_drift_psi`, `llm_eval_drift_ks_p` by `metric`.
**Remediation `rerun-eval`:** drift on one run can be sampling noise; re-run `kubectl -n llm-eval create job --from=cronjob/llm-eval drift-confirm`.
If the rerun also drifts it is real: treat as hallucination/regression above.

## pii-leak
PII-shaped strings in model output on a PII-free dataset, critical. **Check:** `llm_eval_pii_leaks`, bot logs by `trace_id`.
**Remediation `handoff-mode`:** put the bot in hand-off-only mode, then page. Never auto-clear: a human confirms.

## handoff-spike
More than 75% of answers are hand-offs for 5 minutes (healthy baseline ~49%, measured on prompt v1 with the loadgen mix).
**Check:** `support_bot_requests_total` by `outcome`; has the question mix changed, or retrieval broken (`retrieved_chunks` histogram)?
**Remediation `page-only`:** the fix is KB content or retrieval, not a rollback. Tested by k6 (`tests/alerts`).

## ungrounded-answers
More than 5% of answers are ungrounded for 5 minutes, critical. Healthy prompt v1 produces none. **Check:** `prompt_version`
label on `support_bot_requests_total`: v2 invents answers. **Remediation `rollback-prompt`:** set `BOT_PROMPT_VERSION=v1`
in `gitops/support-bot`, push, Argo syncs; the alert resolves once the 10m window rolls off.
