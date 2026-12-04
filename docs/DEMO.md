# Demo: "The bot that invented a refund policy"

**Message:** a latency optimisation silently broke grounding. Latency got *better*, quality got
*worse*, and nothing crashed. Only continuous evaluation caught it, and Grafana tied it to the
exact deploy.

Both the app **and the Grafana Cloud configuration** are deployed by Argo CD: two Applications, `support-bot`
(gitops/support-bot) and `grafana-cloud` (gitops/grafana, reconciled into Grafana Cloud by the Grafana Operator).

Cast: **support-bot** (RAG support assistant, instrumented with OpenTelemetry), deployed by
**Argo CD** from `gitops/support-bot/`; **Alloy** collectors (k8s-monitoring chart) registered in **Fleet Management**; the
**llm-eval** CronJob auditing the live bot; **Grafana Cloud** showing all of it, defined in Terraform.

## Before you go on stage (T-15 min)
1. `terraform apply` done and both Argo apps Synced. (No image build: code ships as ConfigMaps; a fresh
   pod needs up to a minute to `pip install` before it is Ready.)
2. Speed up the audit: set `llm_eval_schedule = "*/2 * * * *"` in `terraform.tfvars`, apply.
3. Let **3+ healthy runs** accumulate (~6 min). Drift needs a baseline.
4. Open: Argo CD (`kubectl -n argocd port-forward svc/argocd-server 8081:443`), Fleet Management
   collector list, the *LLM Eval* dashboard (time range: last 30 min), Explore → Traces.
5. Trigger a run any time: `kubectl -n llm-eval create job --from=cronjob/llm-eval run-$(date +%s)`

## Script (≈8 min)
| # | Say / do | Audience sees |
|---|---|---|
| 1 | "Support bot in production, GitOps-deployed." Show Argo CD app **Synced / Healthy**. | Green app tree, 2 pods. |
| 2 | Dashboard: faithfulness ≈ 0.85, hallucination ≈ 0.15, latency ≈ 440 ms, drift 0. Open a trace. | `ask → retrieve → generate` spans, `bot.top_k=5`. |
| 3 | **Fleet control.** In Fleet Management open a `k8s-monitoring-alloy-*` collector, then add or edit a pipeline attached to it (e.g. match `env=poc`) and save. | Alloy picks it up in ~60 s, no redeploy, no kubectl. |
| 4 | "Someone ships a *latency optimisation*." Edit `gitops/support-bot/kustomization.yaml`: `BOT_TOP_K=1`, `BOT_CONTEXT_CHARS=70`, `BOT_PROMPT_VERSION=v2`. Commit + push. | Argo CD syncs within ~30 s; blue **deploy annotation** lands on every panel. |
| 5 | "Latency just improved 4×. Ship it?" Point at latency ≈ 100 ms. | Looks like a win. |
| 6 | Wait for the next run (≤2 min). | Faithfulness → ~0.58, hallucination → ~0.42, **PII leak = 1** (invented phone number), outcome panel shows red *ungrounded* bars, **drift fires**, alerts go out. |
| 7 | Root cause: alert → dashboard → deploy annotation → commit → trace shows `retrieval.chunks=1`. | One straight line from symptom to commit. |
| 8 | `git revert HEAD && git push`. | Argo rolls back; metrics recover; alert resolves on the next run. |
| 9 | **Monitoring as code, same tool.** Edit an alert threshold in `grafana/alerts.yaml` (e.g. hallucination `0.4` → `0.3`), run `python scripts/gen_grafana_gitops.py`, commit + push. | The `grafana-cloud` app syncs; the rule in Grafana Cloud changes within ~1 minute, with no Grafana click. `gcx alert` confirms it. |

Numbers above are measured from this repo's stub bot with the heuristic judge; expect small variation.

## Honest framing
- The bot's "LLM" is a deterministic stub that behaves the way an over-eager prompt does (grounded
  when the right chunk is in context, confidently invented otherwise). The *mechanics* are real:
  a real deploy, real telemetry, real drift statistics. Say "realistic scenario", not "real incident".
- For a live model, set `BOT_MODE=anthropic` in a follow-up, and use a real judge.

## Reset
`git revert` the config commit (or restore the four literals), wait for Argo, let 3 healthy runs
accumulate. To start over completely: `kubectl -n llm-eval delete pvc llm-eval-state`.
