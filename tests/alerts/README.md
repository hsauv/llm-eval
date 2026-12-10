# Alert tests (k6 fault injection)

An alert is only trusted once a test has made it fire, resolve, and stay quiet on healthy traffic.

| Check | Where | Needs |
|---|---|---|
| Every alert declares `test`, `remediation`, `runbook` | `terraform validate` (module validation) | nothing |
| Every alert has a scenario + runbook anchor | `python scripts/check_alert_coverage.py` | nothing (CI) |
| Eval alerts (hallucination, parity, impact, feed, PII, drift): healthy run stays under the threshold, faulted run crosses it | `python -m unittest tests.alerts.test_eval_alerts -v` | repo requirements only (mock backend, CI) |
| Live alert fires on the fault, resolves on recovery, no false positive | `k6 run` below | k6, a bot, a Grafana read token |

```bash
# token from YOUR shell, read-only (Viewer) service account; never pasted in chat or committed
! read -rs GRAFANA_TOKEN && export GRAFANA_TOKEN
scripts/port-forward.sh   # or any reachable BOT_URL
k6 run -e SCENARIO=handoff-spike -e BOT_URL=http://localhost:8080 \
       -e GRAFANA_URL=https://hanenmizouniorg.grafana.net tests/alerts/alert_test.js
```
Result: thresholds pass/fail plus `alert-test-result.json` (time-to-fire, time-to-resolve, false positives).
Run it against staging/the POC stack: it sends synthetic traffic that skews outcome ratios for ~40 min.

`trigger` meaning: `offline` = the real evaluator on healthy vs faulted fixtures, thresholds parsed from
`terraform/grafana_content.tf`; `k6` = automated live here; `deploy` = needs a bot deployed with the bad config
(`ungrounded-answers`: `BOT_PROMPT_VERSION=v2`); `eval-job` = reserved for an end-to-end run of the eval CronJob
(`kubectl create job --from=cronjob/llm-eval`) to prove the Alloy->Grafana->alert path; not built.

Tuning loop: change the threshold in `terraform/grafana_content.tf`, rerun the scenario, and put the
measured baseline, time-to-fire and false-positive count in the PR description.
