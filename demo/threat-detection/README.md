# Threat detection demo kit

Scripts behind the "Threat detection with Grafana" Page (`pages/threat-detection`).
Synthetic data only: IPs are from 203.0.113.0/24 and usernames are invented.

## Credentials

Set these in your own shell. Never put them in a file, a slide or this repo.

```
export LOKI_URL="https://<your-loki-host>/loki/api/v1/push"
export LOKI_USER="<your-loki-user-id>"
export LOKI_TOKEN="<token-with-logs:write>"
```

Use a dedicated access policy with the `logs:write` scope only, and revoke it after the demo.

## Rehearsal

| When | Command | Expect |
|---|---|---|
| T-30 min | `python warm_baseline.py 45` (leave running) | demo panels show steady normal traffic |
| T-5 min | check Alerting: every demo rule is Normal, not Pending or Firing | clean starting state |
| Scenario 1 | `python attack_bruteforce.py` | rule A Pending then Firing, then rule B |
| Scenario 2 | real `kubectl exec`, or `python fake_exec_event.py` | exec rule fires |
| After | stop the baseline, revoke the token | |

## Files

- `push_logs.py`: the only code that talks to Loki. Prints a clear error without echoing credentials.
- `warm_baseline.py`: harmless background traffic, including a service account reading a secret that the exec rule ignores.
- `attack_bruteforce.py`, `fake_exec_event.py`: the two triggers.
- `audit-policy.yaml`: logs only `pods/exec` and `secrets`; the last rule drops everything else.

The alert rules, the Alloy config and the Assistant prompts are on the Page's presenter view.

## Not verified

The scripts have not been run against a live stack yet: the demo token was never provided to the session that wrote them.
Run the rehearsal once end to end before the client call.
