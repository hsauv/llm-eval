# Migration: Grafana content from Operator/Argo CD to Terraform modules

Run these yourself, in order. Steps marked **DESTRUCTIVE** delete live Grafana objects (dashboards are
recreated by Terraform from `grafana/*.json`; dashboard version history and any manual edits are lost).

Findings that shape the order (checked read-only on the live cluster):
- Argo app `grafana-cloud` has **no deletion finalizer**: deleting/removing it does NOT prune the Operator
  resources. They would keep reconciling and fight Terraform.
- The live folder uid is Operator-generated; Terraform creates uid `llm-eval-poc` with the same title
  "LLM Eval", and Grafana rejects a second folder with that title. Same for rule uids.
- Deleting the Operator Helm release first would leave the CRs stuck on their finalizers. Delete the CRs
  **while the Operator still runs**.

## 0. Preconditions
```bash
export AWS_PROFILE=hanen AWS_REGION=eu-north-1
source ~/.config/llm-eval/secrets.zsh          # TF_VAR_grafana_cloud_bootstrap_token
gcx config current-context && gcx alert groups list   # note what exists today
```
Optional, to keep a copy of the current dashboards: `gcx dashboards list` / export what you want.
The live bot is on `prompt_version` v2 (degraded demo). Decide now: the new `ungrounded-answers` (critical)
and hallucination/PII alerts will fire right after apply while it stays degraded.

## 1. Stop Argo from recreating things (**DESTRUCTIVE** for the Argo app only)
```bash
kubectl -n argocd delete application grafana-cloud      # no finalizer: leaves the CRs in place
```

## 2. Delete the Operator-managed objects while the Operator runs (**DESTRUCTIVE**)
```bash
kubectl -n grafana-operator delete grafananotificationpolicies,grafanaalertrulegroups,grafanacontactpoints,grafanadashboards,grafanafolders --all
kubectl -n grafana-operator get grafanafolders,grafanadashboards,grafanaalertrulegroups,grafanacontactpoints,grafananotificationpolicies
#   wait until "No resources found" (the Operator deletes the Grafana-side objects via finalizers)
gcx alert groups list        # the llm-eval / llm-eval-recording groups must be gone
```

## 3. Plan, then review
```bash
cd terraform && terraform init
terraform plan -out=tfplan -target=grafana_cloud_stack_service_account_token.terraform
terraform apply tfplan                       # stage 1: the replaced service account + token the grafana provider authenticates with
terraform plan -out=tfplan
```
Expected (verified with a real plan against the current state: **9 to add, 1 to change, 6 to destroy**):
- service account + token: **replaced** (the rename forces it; the old token only served the Operator), so
  1 add + 1 destroy each
- destroyed: Operator Helm release, `grafana-operator` namespace, its 2 secrets
- changed in place: `helm_release.argocd_apps` (the `grafana-cloud` app is dropped)
- created: folder, 2 dashboards, alert group, recording group, contact point, notification policy. Anything else (EKS, Alloy, Fleet) changing is a surprise: stop and ask.

## 4. Apply (**changes cloud resources**: confirm the plan first)
```bash
terraform apply tfplan
```

## 5. Verify
```bash
gcx alert groups list                                    # llm-eval-poc-alerts, llm-eval-poc-recording
python scripts/check_alert_coverage.py && python scripts/cardinality_check.py --live
```
Then the live fault test (needs k6, a reachable bot, a read-only token from your shell):
```bash
! read -rs GRAFANA_TOKEN && export GRAFANA_TOKEN
scripts/port-forward.sh        # in another terminal
k6 run -e SCENARIO=handoff-spike -e BOT_URL=http://localhost:8080 \
       -e GRAFANA_URL=https://hanenmizouniorg.grafana.net tests/alerts/alert_test.js
```

## Rollback
`git revert` the two Terraform commits, re-run the Argo app from `gitops/grafana` (still in Git history),
`terraform apply`. Grafana objects are rebuilt by whichever owner is active; never run both.
