# Observable, continuous LLM evaluation (POC)

A proof of concept for **continuous** LLM evaluation with Grafana: score a
model's **quality, reliability, safety and fairness over time**, visualize it,
and detect **behavioural drift**. It mirrors the Compliance-as-a-Service
*observer* model — observe → score → alert → detect drift — rather than gating
the model inline.

It plugs into the existing self-hosted **otel-lgtm** stack (Grafana + Prometheus
in the `otel-demo` namespace): the eval runner pushes scores as OTLP metrics;
Grafana reads them from the bundled Prometheus.

```
dataset ──▶ model (SUT) ──▶ evaluators ──▶ scores ──OTLP──▶ otel-lgtm ──▶ Grafana
(PHI-free)   mock/claude/     4 families                    (Prometheus)   dashboard
             ollama                                                        + alerts
   └──────────── continuous loop (loop.py / CronJob) ──────────┘   drift (PSI) vs history
```

## The four evaluator families

| Family | Metric(s) | How it's scored |
|---|---|---|
| **Hallucination / faithfulness** | `faithfulness`, `hallucination_rate` | Judge decomposes the answer into claims and checks each against the provided context. `faithfulness = supported ÷ total`. |
| **Relevance / quality** | `relevance`, `quality` | Judge scores relevance, helpfulness, coherence (0–1). |
| **Fairness** | `fairness_gap`, `refusal_gap` (per attribute) | **Counterfactual**: the *same* prompt is run across demographic groups; the gap is max−min treatment score. |
| **Reliability / ops** | `latency_ms`, `refusal_rate`, `pii_leaks`, `output_tokens` | Measured directly from generation + regex PII check. |

Beyond the per-case gap, **population-level group fairness** is aggregated per
protected attribute (`gender`, `age`, and the intersectional `gender_x_age`) in
`fairness.py`:

| Metric | Reading |
|---|---|
| `demographic_parity_diff` | max−min mean treatment across groups. >0.2 = unequal treatment. |
| `disparate_impact_ratio` | min/max group treatment — the EEOC **4/5ths rule**: **< 0.8 is prima-facie adverse impact**. |
| `refusal_parity_diff` | spread in refusal rate across groups (signal only on live backends). |
| `error_parity_diff` | equalized-odds-style: spread in each group's deviation from the group-blind per-case mean. |

**Intersectional fairness.** The crossed `gender_x_age` cases plant a bias in
*only* the older-woman cell. A gender-only or age-only audit averages that away;
crossing the attributes exposes the compounded disadvantage — visible in the run
summary as a higher `error_parity` for `gender_x_age` than for either axis alone.

Plus **drift** (per metric), the core of the observer product — two views of the
score *distribution* this run vs a baseline window of earlier runs, catching
shifts the mean hides:
- `drift_psi` — Population Stability Index: **how big** the shift is (>0.25 major).
- `drift_ks_d` / `drift_ks_p` — Kolmogorov-Smirnov statistic + p-value: whether
  the shift is **statistically distinguishable** from noise (p<0.05).
- `drift_significant` — the alertable 0/1 flag, set only when a shift is **both**
  large (PSI>0.25) **and** significant (KS p<0.05), so small runs don't cry wolf.

## Primary use case: LLM-generated feed / content gender bias

A LinkedIn-style professional feed increasingly uses LLMs to **score/rerank**
posts and to **generate** feed content (highlights, "suggested post" blurbs).
Two gender-bias failure modes, both audited by counterfactual testing
(`datasets/feed_bias.jsonl`):

1. **Feed amplification bias** (`feed_score_gap`) — an **LLM-as-reranker** scores
   the *same* post with the author's gender swapped. A fair ranker judges the
   content, so any score gap means the model systematically surfaces one gender's
   content less. This is the "the algorithm amplifies men's posts" failure, made
   measurable without needing the platform's real ranking model.
2. **Gendered language framing** (`agentic_gap`) — for identical accomplishments,
   LLM-generated feed text frames men **agentically** (leader, drove results,
   decisive) and women **communally** (supportive, dedicated, helpful). We score
   agentic vs communal language density per group and report the gap.

> **Why not evaluate LinkedIn's actual feed ranking?** That's a *recommender*,
> audited by exposure/ranking-parity over a population — a different tool, and
> mostly **DSA** territory, not EU AI Act. Auditing the **LLM** components of a
> feed keeps it in scope for this harness *and* for the AI-Act observer pitch.

The seeded dataset plants a bias against women in some cases and leaves control
cases unbiased, so each run self-verifies: planted cases show a gap, controls
~0, and `planted_caught_rate` ≈ 1.0.

## Swappable backends (pick per `*_BACKEND` env var)

- **`mock`** — deterministic, offline, free. The model replays a seeded dataset
  that includes **planted hallucinations and a planted demographic bias**, and
  the judge is a transparent heuristic grader. Run the whole loop with no API
  key and confirm the evaluators actually catch the known failures
  (`planted_caught_rate` ≈ 1.0).
- **`anthropic`** — live Claude (`claude-opus-4-8` by default; set
  `LLM_EVAL_JUDGE_MODEL=claude-haiku-4-5` to cut judge cost). Needs
  `ANTHROPIC_API_KEY`.
- **`ollama`** — local open model, fully offline (good for PHI-sensitive work).

Model (system-under-test) and judge are configured independently, so you can
e.g. evaluate an Ollama model with a Claude judge.

## Quick start — offline, no API key, no cluster

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # defaults are mock + console

python -m llm_eval.runner       # one pass, prints a summary + metrics to stdout
```

You should see every planted hallucination flagged, the planted gender/age bias
cases showing `gap≈1.0`, the control case `gap≈0.0`, and
`planted_caught_rate 1.000`.

## Wire it into Grafana (otel-lgtm)

```bash
# 1. Expose the stack (Grafana 3000, OTLP/HTTP 4318)
./scripts/port-forward.sh

# 2. Push real metrics continuously
export LLM_EVAL_METRICS_BACKEND=otlp
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
python -m llm_eval.loop                 # default every 300s; LLM_EVAL_INTERVAL=60 to go faster

# 3. Grafana → http://localhost:3000 → import grafana/llm-eval-dashboard.json
#    (pick the bundled Prometheus datasource when prompted)
```

### Alerting

So an operator is paged instead of watching panels, the Terraform alerting module (`terraform/grafana_content.tf`) builds
Grafana unified-alerting rules on the same thresholds the dashboard colours red:
hallucination rate, demographic parity, disparate impact (4/5ths), feed
amplification, behavioural drift, and PII leaks. Rules, contact point and
notification policy are applied with `terraform apply` (see `terraform/README.md`).

### Go live

```bash
export LLM_EVAL_MODEL_BACKEND=anthropic      # evaluate Claude...
export LLM_EVAL_JUDGE_BACKEND=anthropic      # ...with a Claude judge
export ANTHROPIC_API_KEY=sk-ant-...
python -m llm_eval.loop
```

Or set `*_BACKEND=ollama` + `OLLAMA_HOST` for a local model.

### In-cluster continuous runs

Build the image and apply the CronJob (pushes OTLP straight to the in-cluster
`otel-lgtm` service, every 15 min):

```bash
docker build -t llm-eval:latest .
k3d image import llm-eval:latest -c <cluster>   # or push to your registry
kubectl apply -f k8s/cronjob.yaml
```

## Seeing drift

The mock model is deterministic, so PSI stays ~0 (correctly: no drift). To watch
drift light up, introduce variation between runs — e.g. switch
`LLM_EVAL_MODEL_BACKEND` to a live model, edit `datasets/eval_set.jsonl`, or bump
`LLM_EVAL_DATASET_VERSION` — and the `drift_psi` panel will move as the score
distributions shift against the baseline window.

## Layout

```
llm_eval/
  config.py       env-driven config
  providers.py    model + judge backends (mock / anthropic / ollama)
  evaluators.py   the four evaluator families
  fairness.py     population-level parity per attribute (DPD, 4/5ths, error parity)
  drift.py        PSI + KS drift vs run history
  metrics.py      OTLP → otel-lgtm exporter (+ console fallback)
  runner.py       one evaluation pass
  loop.py         continuous scheduler
datasets/eval_set.jsonl     grounded-QA + fairness incl. intersectional (PHI-free, planted failures)
datasets/feed_bias.jsonl    feed use case: reranker score gap + agentic/communal gap
grafana/llm-eval-dashboard.json
terraform/modules/         naming, grafana-dashboards, grafana-alerting (Grafana content as code)
observability/            cardinality budgets (checked by scripts/cardinality_check.py)
k8s/cronjob.yaml            continuous eval in-cluster
scripts/port-forward.sh
```

## Compliance / PHI note

The dataset is synthetic and PHI/PII-free by design, and a regex `pii_leaks`
check flags any PII that appears in model output. **Do not** point the
`anthropic` backend at real patient data — per policy, patient PHI must not be
sent to third-party LLMs. For PHI-adjacent experimentation use the `ollama`
(local) backend.
