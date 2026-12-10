# llm-eval on AWS EKS + Grafana Cloud (Terraform)

```
EKS (VPC, managed nodes, EBS CSI)
 ├─ Alloy (Helm) ── remotecfg ──▶ Grafana Cloud Fleet Management ◀── Terraform pipelines
 │    ├─ pipeline k8s-metrics   → cAdvisor + Alloy self metrics → Cloud Prometheus
 │    └─ pipeline llm-eval-otlp → OTLP receiver :4318 → Cloud OTLP gateway
 └─ llm-eval CronJob (+ PVC for drift history) ── OTLP ──▶ Alloy receiver
Grafana Cloud content (folder, dashboards, alert + recording rules, contact point, policy) is built by
Terraform modules (modules/naming, grafana-dashboards, grafana-alerting; wired in grafana_content.tf)
```

Telemetry is collected by Grafana's `k8s-monitoring` chart (`k8s_monitoring.tf`): cluster metrics,
pod logs, events and an OTLP receiver (Application Observability). Its Alloy collectors register in
Fleet Management, where they can be inspected and extended with extra pipelines.

## Prerequisites
- `terraform`, `aws`, `kubectl`, `helm`; AWS credentials for the target account (SSO profile). No Docker:
  the apps run on the stock `python:3.12-slim` image with their source shipped as ConfigMaps.
- A Grafana Cloud stack with Fleet Management enabled, and a bootstrap Cloud access policy token
  (organization realm; scopes in `variables.tf`). `cp terraform.tfvars.example terraform.tfvars`.

## Using a cluster you already created (console)
Set `existing_cluster_name = "<name>"` (and `aws_region`) in `terraform.tfvars`; no VPC/EKS is created.
Requirements on that cluster:
- Your AWS identity has cluster-admin (an EKS access entry with `AmazonEKSClusterAdminPolicy`, or aws-auth).
- Worker nodes are EC2 (Alloy/CronJob need schedulable nodes with outbound internet; Fargate-only won't work well).
- For persistent drift history, the `aws-ebs-csi-driver` addon is installed (with a role); otherwise set
  `persist_drift_history = false`.
- Your IP can reach the API endpoint (public access, or run from inside the VPC).
In that mode skip `-target=module.eks` in stage 1 below.

## Apply (staged — the Kubernetes/Grafana providers depend on resources created first)
```bash
source ~/.config/llm-eval/secrets.zsh      # exports TF_VAR_grafana_cloud_bootstrap_token (chmod 600 file)
export AWS_PROFILE=hanen AWS_REGION=eu-north-1
terraform init

# Stage 1: credentials that later provider configuration depends on
terraform apply \
  -target=grafana_cloud_stack_service_account_token.terraform \
  -target=grafana_cloud_stack_service_account_token.argocd \
  -target=grafana_cloud_access_policy_token.terraform_fleet \
  -target=grafana_cloud_access_policy_token.alloy
# (building a NEW cluster instead? also add -target=module.eks)

# Commit + push gitops/ so Argo CD can read it, then:
terraform apply                            # stage 2: everything else
$(terraform output -raw kubeconfig_command)
kubectl -n llm-eval create job --from=cronjob/llm-eval first-run   # don't wait 15 min
```
Then open Argo CD (`terraform output argocd_port_forward`): both apps, `support-bot` and `grafana-cloud`, should be Synced. The dashboard appears in Grafana under *LLM Eval*, and the collector under
Grafana Cloud → Connections → Collector/Fleet Management.

## Who owns what
| Owner | Manages |
|---|---|
| **Terraform** (this folder) | Alloy, Fleet Management pipelines, Argo CD, all credentials/secrets, **and all Grafana content**: folder, dashboards, alert + recording rules, contact point, notification policy |
| **Argo CD** | the `support-bot` app (gitops/support-bot) only |

Dashboards: edit `../grafana/*-dashboard.json`. Alerts/recording rules: edit `local.alert_rules` /
`local.recording_rules` in `grafana_content.tf`. Then `terraform apply`.

### Naming convention (enforced by `modules/naming` + variable validation)
| Object | Pattern | Example |
|---|---|---|
| Folder uid | `<project>-<env>` | `llm-eval-poc` |
| Alert rule uid | `<project>-<slug>` | `llm-eval-hallucination` |
| Rule group / contact point | `<project>-<env>-<kind>` | `llm-eval-poc-alerts`, `llm-eval-poc-email` |
| Recording rule | `level:metric:operation` | `llm_eval:hallucination_rate:max` |
All lowercase kebab-case; a bad slug/severity/recording name fails `terraform validate/plan`.

### Migrating from the Operator-managed setup
Remove the old `grafana-cloud` Argo app and let it prune (or delete the Operator CRs) BEFORE the first
apply of these modules: Grafana rejects a second folder titled "LLM Eval" and duplicate rule uids.
Then `terraform apply` (the operator service account is renamed in place via `moved` blocks; the
Operator Helm release and its secrets are destroyed).

### Alerts are tested, not just defined
Every rule in `local.alert_rules` must declare `test` (scenario + trigger), `remediation` and `runbook`
(`docs/RUNBOOKS.md#anchor`); the module's validations are exercised by
`terraform -chdir=modules/grafana-alerting test`. `scripts/check_alert_coverage.py` ties rules to
k6 scenarios in `tests/alerts/` (fault injection: must fire, must resolve, no false positive on baseline).
See `tests/alerts/README.md`.

### Cardinality
`observability/cardinality-budgets.yaml` + `python scripts/cardinality_check.py [--live]`, driven by the
`metrics-cardinality` agent (`.claude/agents/`). Run it before merging metric/label/alert changes.

## Demo stack (GitOps)
Terraform also installs **Argo CD** (watching `gitops/support-bot` in `gitops_repo_url`) and wires
Argo notifications to post deploy annotations to Grafana. The repo must be readable by Argo CD: if it is private, set `TF_VAR_gitops_repo_token` (read-only PAT).
Script and timings: `../docs/DEMO.md`.

## Cost & teardown
Roughly $0.30/hr (EKS control plane, 2× t3.large, one NAT gateway). `terraform destroy` removes it.

## Caveats
- `grafana_notification_policy` replaces the stack's root policy — use a dedicated POC stack.
- `anthropic_api_key` is stored in state; use an encrypted remote backend before using it.
- API endpoint is public; set `api_allowed_cidrs` to your IP.
- Validated with `terraform validate` only; no `plan`/`apply` has been run (no AWS/Grafana credentials here).
