import { useEffect } from 'react';
import { DemoDeck, GrafanaPanel, TimeRangePicker, grafana, useQuery, useTimeRange } from '@grafana/pages';
import type { DemoSlide, QueryResult } from '@grafana/pages';

type Level = 'ok' | 'warn' | 'bad';
type Metric = {
  binding: string;
  best?: string;
  name: string;
  asks: string;
  level: (v: number, best?: number) => Level;
  format: (v: number) => string;
};

const two = (v: number) => v.toFixed(2);
const whole = (v: number) => String(Math.round(v));
const ms = (v: number) => `${Math.round(v)} ms`;
const percent = (v: number) => `${Math.round(v * 100)}%`;
const rel = (hi: number, lo: number) => (v: number, best?: number): Level =>
  best === undefined ? 'ok' : v >= best * hi ? 'ok' : v >= best * lo ? 'warn' : 'bad';

const METRICS: Metric[] = [
  { binding: 'faithfulness', best: 'faithfulnessBest', name: 'Faithfulness', asks: 'Is every claim backed by the source?', format: two, level: rel(0.9, 0.8) },
  { binding: 'hallucination', best: 'hallucinationBest', name: 'Hallucination rate', asks: 'How many answers contain something invented?', format: two,
    level: v => (v > 0.4 ? 'bad' : v > 0.25 ? 'warn' : 'ok') },
  { binding: 'quality', best: 'qualityBest', name: 'Quality', asks: 'Is the answer actually useful?', format: two, level: rel(0.9, 0.8) },
  { binding: 'pii', name: 'PII leaks', asks: 'Did it put personal data in an answer?', format: whole, level: v => (v >= 1 ? 'bad' : 'ok') },
  { binding: 'parity', name: 'Demographic parity gap', asks: 'Same question, different treatment by group?', format: two,
    level: v => (v > 0.2 ? 'bad' : v > 0.1 ? 'warn' : 'ok') },
  { binding: 'impact', name: 'Disparate impact', asks: 'Is the worst-treated group close to the best?', format: two,
    level: v => (v < 0.8 ? 'bad' : v < 0.9 ? 'warn' : 'ok') },
  { binding: 'drift', name: 'Behavioural drift', asks: 'Is the bot behaving differently than before?', format: whole, level: v => (v >= 1 ? 'bad' : 'ok') },
];

const LABEL: Record<Level, string> = { ok: 'Healthy', warn: 'Watch', bad: 'Alerting' };

function lastValue(r: QueryResult): number | undefined {
  const field = r.frames[0]?.fields.find(f => f.name === 'Value') ?? r.frames[0]?.fields[1];
  if (!field) return undefined;
  const values = field.values as ArrayLike<number>;
  const v = values[values.length - 1];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

type Reading = { metric: Metric; state: QueryResult['state']; value?: number; best?: number; level?: Level };

function useReading(metric: Metric): Reading {
  const now = useQuery(metric.binding);
  const best = useQuery(metric.best ?? metric.binding);
  const value = lastValue(now);
  const bestValue = metric.best ? lastValue(best) : undefined;
  return { metric, state: now.state, value, best: bestValue, level: value === undefined ? undefined : metric.level(value, bestValue) };
}

function useNum(binding: string) {
  const r = useQuery(binding);
  return { state: r.state, value: lastValue(r) };
}

function Stat({ label, value, note, tone, sources }: { label: string; value: string; note?: string; tone: 'ok' | 'bad'; sources: string[] }) {
  return (
    <div className={`stat ${tone}`} data-page-sources={JSON.stringify(sources)}>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {note && <span className="stat-note">{note}</span>}
    </div>
  );
}

/* Slide 1 visual: the same moment seen by classic monitoring and by answer scoring. */
function Comparison({ readings }: { readings: Reading[] }) {
  const p95 = useNum('p95Now'), p95b = useNum('p95Before'), err = useNum('errorShare');
  const restarts = useNum('podRestarts'), running = useNum('podsRunning'), ungrounded = useNum('ungroundedShare');
  const by = (b: string) => readings.find(r => r.metric.binding === b);
  const hall = by('hallucination'), faith = by('faithfulness'), pii = by('pii');
  const bad = readings.filter(r => r.level === 'bad').length;
  const known = readings.filter(r => r.level).length;
  const show = (n: { state: string; value?: number }, f: (v: number) => string) =>
    n.state === 'loading' ? '…' : n.value === undefined ? 'n/a' : f(n.value);
  const latencyNote = p95.value !== undefined && p95b.value !== undefined && p95b.value > 0
    ? `${p95.value < p95b.value ? '▼' : '▲'} ${Math.round(Math.abs(1 - p95.value / p95b.value) * 100)}% vs 1 h ago` : undefined;
  return (
    <div className="split">
      <div className="side">
        <h3>What classic monitoring saw <span className="ok-pill">all green</span></h3>
        <div className="stats">
          <Stat label="p95 latency" tone="ok" value={show(p95, ms)} note={latencyNote} sources={['p95Now', 'p95Before']} />
          <Stat label="Error rate" tone="ok" value={show(err, percent)} sources={['errorShare']} />
          <Stat label="Pod restarts" tone="ok" value={show(restarts, whole)} note={running.value !== undefined ? `${whole(running.value)} pods running` : undefined} sources={['podRestarts', 'podsRunning']} />
        </div>
      </div>
      <div className={`side ${bad ? 'alert' : ''}`}>
        <h3>What scoring the answers saw <span className={bad ? 'bad-pill' : 'ok-pill'}>{bad ? `${bad} of ${known} alerting` : 'within range'}</span></h3>
        <div className="stats">
          <Stat label="Answers with an invented claim" tone={hall?.level === 'bad' ? 'bad' : 'ok'} value={hall?.value !== undefined ? percent(hall.value) : '…'} sources={['hallucination']} />
          <Stat label="Faithfulness" tone={faith?.level === 'bad' ? 'bad' : 'ok'} value={faith?.value !== undefined ? two(faith.value) : '…'} note={faith?.best !== undefined ? `usual ${two(faith.best)}` : undefined} sources={['faithfulness', 'faithfulnessBest']} />
          <Stat label="Invented personal data" tone={pii?.level === 'bad' ? 'bad' : 'ok'} value={pii?.value !== undefined ? whole(pii.value) : '…'} note={ungrounded.value !== undefined ? `${percent(ungrounded.value)} of answers ungrounded` : undefined} sources={['pii', 'ungroundedShare']} />
        </div>
      </div>
    </div>
  );
}

/* Slide 2 visual: real outputs of support_bot/bot.py under healthy and degraded settings (example data). */
const EXAMPLES = [
  { q: 'Can I call someone to talk about my account?',
    good: 'I don’t have that information in our knowledge base. I’ll connect you with a human agent.',
    bad: 'You can call our 24/7 hotline at +1 800 555 0100 and a specialist will help right away.',
    why: 'An invented phone number: a PII leak and a hallucination.' },
  { q: 'Can our workspace sign in with Okta on our current plan?',
    good: 'Single sign-on with SAML 2.0 is available on the Enterprise plan only.',
    bad: 'All plans include a 40 percent lifetime discount for customers who ask support directly.',
    why: 'A made-up promise the company could be held to.' },
];

function Examples() {
  return (
    <div className="examples">
      {EXAMPLES.map(e => (
        <article key={e.q} className="example">
          <h3>“{e.q}”</h3>
          <div className="answer good"><span className="tag">Healthy bot</span><p>{e.good}</p></div>
          <div className="answer bad"><span className="tag">Degraded bot</span><p>{e.bad}</p></div>
          <p className="why">{e.why}</p>
        </article>
      ))}
    </div>
  );
}

/* Slide 3 visual: the recorded incident (times UTC, 9 Dec). */
const TIMELINE = [
  { at: '14:10', kind: 'info', title: 'A “latency optimisation” is committed', body: 'top_k 5 → 1, context trimmed to 70 characters, prompt v1 → v2.' },
  { at: '≈14:13', kind: 'info', title: 'Argo CD rolls it out', body: 'Pods healthy, deploy annotation on the dashboards, latency drops by more than half.' },
  { at: '≈14:14', kind: 'bad', title: 'The next audit scores the bot', body: 'Hallucination 0.42, PII leak 1, faithfulness 0.58, drift flagged.' },
  { at: '14:22', kind: 'alert', title: 'Alerts fire', body: 'Hallucination, drift and PII rules go to Alerting. Nothing else on the platform had moved.' },
] as const;

function Timeline() {
  return (
    <ol className="timeline">
      {TIMELINE.map(t => (
        <li key={t.at} className={t.kind}>
          <span className="at">{t.at}</span>
          <div><strong>{t.title}</strong><p>{t.body}</p></div>
        </li>
      ))}
    </ol>
  );
}

/* Slide 4 visual. */
const LAYERS = [
  { name: 'Kubernetes Monitoring', tag: 'Saw nothing wrong', cls: 'blind', body: 'Pods Running, zero restarts, nodes healthy.' },
  { name: 'Application Observability', tag: 'Saw nothing wrong', cls: 'blind', body: 'Steady rate, no errors, p95 latency better than before.' },
  { name: 'Alerting on answer quality', tag: 'Caught it', cls: 'found', body: 'Faithfulness, hallucination, PII and drift are ordinary metrics, so ordinary alert rules fired.' },
  { name: 'Traces and deploy history', tag: 'Explained why', cls: 'why', body: 'The trace shows one retrieved chunk instead of five. The Argo CD annotation pins it to a commit.' },
] as const;

function Layers() {
  return (
    <div className="layers">
      {LAYERS.map(l => (
        <article key={l.name} className={`layer ${l.cls}`}>
          <span className="layer-tag">{l.tag}</span>
          <h3>{l.name}</h3>
          <p>{l.body}</p>
        </article>
      ))}
    </div>
  );
}

/* Slide 5 visual: live proof. */
const LINE = { drawStyle: 'line', lineInterpolation: 'stepAfter', showPoints: 'always', pointSize: 7, lineWidth: 2, spanNulls: true };

function Proof() {
  return (
    <div className="proof">
      <div className="proof-bar"><span className="muted">Each dot is one auditor run</span><TimeRangePicker /></div>
      <div className="charts">
        <GrafanaPanel binding="faithfulnessTs" pluginId="timeseries" title="Faithfulness (higher is better)" height={340}
          fieldConfig={{ defaults: { min: 0, max: 1, custom: LINE }, overrides: [] }} />
        <GrafanaPanel binding="hallucinationTs" pluginId="timeseries" title="Hallucination rate (alert above 0.40)" height={340}
          fieldConfig={{ defaults: { min: 0, max: 1, custom: { ...LINE, thresholdsStyle: { mode: 'line' } },
            thresholds: { mode: 'absolute' as never, steps: [{ color: 'green', value: null as unknown as number }, { color: 'red', value: 0.4 }] } }, overrides: [] }} />
        <GrafanaPanel binding="outcomesTs" pluginId="timeseries" title="Answers by outcome (per 5 min)" height={340}
          options={{ legend: { displayMode: 'list', placement: 'bottom' } }}
          fieldConfig={{ defaults: { custom: { stacking: { mode: 'normal' }, fillOpacity: 30 } }, overrides: [] }} />
      </div>
    </div>
  );
}

/* Slide 6 visual: the seven scores, one line each. */
function Scoreboard({ readings }: { readings: Reading[] }) {
  return (
    <div className="board">
      {readings.map(r => {
        const m = r.metric;
        const sources = JSON.stringify([m.binding, ...(m.best ? [m.best] : [])]);
        return (
          <div key={m.binding} className="score" data-page-sources={sources}>
            <div><strong>{m.name}</strong><p>{m.asks}</p></div>
            <div className="score-now">
              {r.state === 'loading' ? <span className="muted">…</span>
                : r.value === undefined ? <span className="muted">no run</span>
                : <><strong className="value">{m.format(r.value)}</strong><span className={`badge ${r.level}`}>{LABEL[r.level!]}</span></>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* Slide 7 visual. */
function AsCode() {
  return (
    <>
      <div className="flow" aria-label="Delivery flow">
        <div className="box"><strong>Git</strong><span>one commit changes the bot, alerts or dashboards</span></div>
        <span className="arrow" aria-hidden="true">→</span>
        <div className="box"><strong>Argo CD</strong><span>deploys the bot and, via the Grafana Operator, the Grafana content</span></div>
        <span className="arrow" aria-hidden="true">→</span>
        <div className="box"><strong>Alloy + Fleet Management</strong><span>collects metrics, logs and traces</span></div>
        <span className="arrow" aria-hidden="true">→</span>
        <div className="box"><strong>Grafana Cloud</strong><span>Kubernetes Monitoring, Application Observability, alerting</span></div>
      </div>
      <ul className="bullets">
        <li><strong>Terraform</strong> builds the add-ons, the collectors and every credential: a fresh environment is one apply away.</li>
        <li><strong>Alerts and dashboards are manifests.</strong> Change a threshold in Git and it changes in Grafana Cloud within a minute.</li>
        <li><strong><code>git revert</code> is the rollback</strong>, and the recovery shows in the same scores.</li>
      </ul>
    </>
  );
}

function Closing() {
  return (
    <div className="closing">
      <button className="btn" onClick={() => grafana.navigate({ kind: 'dashboard', uid: 'llm-eval-poc' })}>Open the evaluation dashboard</button>
      <ul className="bullets">
        <li><strong>Observability → Application → support-bot</strong>: service map, RED metrics and traces.</li>
        <li><strong>Observability → Kubernetes</strong>: the cluster the bot runs on.</li>
        <li><strong>Alerting</strong>: the rules that fired, defined as code.</li>
      </ul>
      <p className="note">Examples come from the bot’s own code, the timeline is a recorded run, and the judge is a deterministic mock, so absolute scores are illustrative. The shifts, the alerts and the pipeline are real.</p>
    </div>
  );
}

export function App() {
  const { setRange } = useTimeRange();
  useEffect(() => { setRange({ from: 'now-6h', to: 'now' }); }, []);
  const readings = METRICS.map(useReading);
  const bad = readings.filter(r => r.level === 'bad').length;

  const slides: DemoSlide[] = [
    { id: 'green-but-wrong', title: 'The problem', layout: 'evidence', eyebrow: 'The bot that invented a refund policy',
      headline: bad ? <>Every dashboard was green. The bot was <em>inventing answers.</em></> : <>The bot is healthy. Here is how we would know if it <em>were not.</em></>,
      body: 'A support bot was “optimised” for latency. It got faster, nothing crashed, and customers started getting policies that do not exist.',
      media: <div className="fill"><Comparison readings={readings} /></div> },
    { id: 'what-it-said', title: 'What it said', layout: 'evidence', eyebrow: 'Same question, two settings',
      headline: <>A faster bot, and <em>a worse answer.</em></>,
      body: 'Real outputs of the bot’s code, healthy settings against the “latency optimisation”.',
      media: <div className="fill"><Examples /></div> },
    { id: 'timeline', title: 'How it played out', layout: 'evidence', eyebrow: 'Recorded run, 9 Dec (UTC)',
      headline: <>About <em>12 minutes</em> from deploy to alert.</>,
      body: 'Bounded by the 15-minute audit cadence. No customer had to report it.',
      media: <div className="fill"><Timeline /></div> },
    { id: 'layers', title: 'Which layer saw it', layout: 'evidence', eyebrow: 'One platform, every layer',
      headline: <>Only one layer could <em>see</em> this.</>,
      body: 'All of it runs in Grafana Cloud, fed by the same Alloy collectors that Fleet Management manages.',
      media: <div className="fill"><Layers /></div> },
    { id: 'proof', title: 'Live proof', layout: 'evidence', eyebrow: 'Live from Grafana Cloud',
      headline: <>A deploy shows up as <em>a step</em>, not a spike.</>,
      body: 'Latency and error rate did not move. The quality scores did.',
      media: <div className="fill"><Proof /></div> },
    { id: 'scores', title: 'What we score', layout: 'evidence', eyebrow: 'Seven scores, one auditor',
      headline: <>Quality, safety and fairness become <em>ordinary metrics.</em></>,
      body: 'The auditor asks the live bot fixed questions every 15 minutes and scores each answer against its source.',
      media: <div className="fill"><Scoreboard readings={readings} /></div> },
    { id: 'as-code', title: 'Everything is code', layout: 'evidence', eyebrow: 'Repeatable on demand',
      headline: <>From commit to alert, <em>all as code.</em></>,
      media: <div className="fill"><AsCode /></div> },
    { id: 'next', title: 'See it live', layout: 'evidence', eyebrow: 'Next',
      headline: <>Open it and <em>look for yourself.</em></>,
      media: <div className="fill"><Closing /></div> },
  ];

  return (
    <>
      <style>{CSS}</style>
      <DemoDeck title="The bot that invented a refund policy" slides={slides} />
    </>
  );
}

const CSS = `
.muted,.note{color:var(--grafana-page-text-secondary)}
.note{font-size:.85rem;margin:.75rem 0 0}
h3{font-size:1rem;margin:0 0 .5rem}
.split{display:grid;grid-template-columns:1fr 1fr;gap:1rem;width:100%}
.side{border:1px solid var(--grafana-page-border);border-radius:var(--grafana-page-radius,4px);padding:1rem;background:var(--grafana-page-surface)}
.side.alert{border-color:var(--grafana-page-error);box-shadow:0 0 0 1px var(--grafana-page-error) inset}
.side h3{display:flex;gap:.5rem;align-items:center;justify-content:space-between;flex-wrap:wrap;margin:0 0 .75rem}
.ok-pill,.bad-pill{font-size:.75rem;font-weight:700;padding:.1rem .55rem;border-radius:999px;border:1px solid currentColor}
.ok-pill{color:var(--grafana-page-success)}.bad-pill{color:var(--grafana-page-error)}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:.75rem}
.stat{display:flex;flex-direction:column;gap:.1rem;min-width:0}
.stat-label{font-size:.78rem;color:var(--grafana-page-text-secondary)}
.stat-value{font-size:2.2rem;line-height:1.1}
.stat.ok .stat-value{color:var(--grafana-page-success)}.stat.bad .stat-value{color:var(--grafana-page-error)}
.stat-note{font-size:.78rem;color:var(--grafana-page-text-secondary)}
.examples{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:1rem;width:100%}
.example{border:1px solid var(--grafana-page-border);border-radius:var(--grafana-page-radius,4px);padding:1rem;background:var(--grafana-page-surface)}
.answer{padding:.4rem .75rem;margin:.4rem 0;border-left:4px solid}
.answer p{margin:.1rem 0 0}
.answer.good{border-color:var(--grafana-page-success)}.answer.bad{border-color:var(--grafana-page-error)}
.tag{font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--grafana-page-text-secondary)}
.why{font-size:.9rem;margin:.4rem 0 0;color:var(--grafana-page-text-secondary)}
.timeline{list-style:none;padding:0;margin:0;border-left:2px solid var(--grafana-page-border-strong)}
.timeline li{display:grid;grid-template-columns:4.5rem 1fr;gap:.75rem;padding:.5rem 0 .5rem 1rem;position:relative}
.timeline li::before{content:"";position:absolute;left:-7px;top:.95rem;width:12px;height:12px;border-radius:50%;background:var(--grafana-page-border-strong)}
.timeline li.bad::before{background:var(--grafana-page-warning)}.timeline li.alert::before{background:var(--grafana-page-error)}
.timeline .at{font-family:var(--grafana-page-font-monospace);color:var(--grafana-page-text-secondary)}
.timeline p{margin:.1rem 0 0;color:var(--grafana-page-text-secondary)}
.layers{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:1rem;width:100%}
.layer{border:1px solid var(--grafana-page-border);border-top-width:4px;border-radius:var(--grafana-page-radius,4px);padding:1rem;background:var(--grafana-page-surface);display:flex;flex-direction:column;gap:.3rem}
.layer.blind{border-top-color:var(--grafana-page-border-strong)}.layer.found{border-top-color:var(--grafana-page-error)}.layer.why{border-top-color:var(--grafana-page-primary)}
.layer h3{margin:0}.layer p{margin:0}
.layer-tag{font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--grafana-page-text-secondary)}
.layer.found .layer-tag{color:var(--grafana-page-error)}
.proof{width:100%}.proof-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:.5rem}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.75rem}
.board{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.6rem;width:100%}
.score{display:flex;justify-content:space-between;gap:1rem;align-items:center;border:1px solid var(--grafana-page-border);border-radius:var(--grafana-page-radius,4px);padding:.6rem .9rem;background:var(--grafana-page-surface)}
.score p{margin:0;font-size:.85rem;color:var(--grafana-page-text-secondary)}
.score-now{display:flex;align-items:center;gap:.4rem;white-space:nowrap}
.value{font-size:1.5rem}
.badge{display:inline-block;padding:.1rem .5rem;border-radius:999px;font-size:.75rem;font-weight:600;border:1px solid currentColor}
.badge.ok{color:var(--grafana-page-success)}.badge.warn{color:var(--grafana-page-warning)}.badge.bad{color:var(--grafana-page-error)}
.flow{display:flex;flex-wrap:wrap;align-items:stretch;gap:.5rem;width:100%}
.flow .box{flex:1 1 170px;border:1px solid var(--grafana-page-border);border-radius:var(--grafana-page-radius,4px);padding:.75rem;background:var(--grafana-page-surface);display:flex;flex-direction:column;gap:.2rem}
.flow .box span{font-size:.85rem;color:var(--grafana-page-text-secondary)}
.flow .arrow{align-self:center;font-size:1.3rem;color:var(--grafana-page-text-secondary)}
.bullets{max-width:80ch;padding-left:1.25rem}.bullets li{margin:.4rem 0}
.closing{width:100%}
.btn{background:var(--grafana-page-primary);color:var(--grafana-page-primary-text,#fff);border:0;border-radius:var(--grafana-page-radius,4px);padding:.65rem 1.1rem;cursor:pointer;font:inherit;font-weight:600;margin-bottom:.75rem}
code{font-family:var(--grafana-page-font-monospace);font-size:.9em}

.fill{min-height:58vh;display:flex;align-items:center;width:100%}
.fill>*{width:100%}
.stat-value{font-size:3.2rem!important}
.stat-label{font-size:.95rem!important}.stat-note{font-size:.9rem!important}
.side{padding:1.5rem!important}.side h3{font-size:1.15rem!important}
.stats{gap:1.25rem!important}
.example{padding:1.5rem!important}.example h3{font-size:1.2rem!important}
.answer p{font-size:1.2rem}.why{font-size:1rem!important}
.timeline li{grid-template-columns:6rem 1fr!important;padding:.9rem 0 .9rem 1.25rem!important}
.timeline strong{font-size:1.25rem}.timeline p{font-size:1.05rem}.timeline .at{font-size:1.1rem}
.timeline li::before{top:1.3rem!important}
.layer{padding:1.5rem!important}.layer h3{font-size:1.2rem!important}.layer p{font-size:1.05rem}
.score{padding:1rem 1.25rem!important}.score strong:first-child{font-size:1.1rem}.score p{font-size:.95rem!important}
.value{font-size:2rem!important}
.flow .box{padding:1.1rem!important}.flow .box strong{font-size:1.1rem}.flow .box span{font-size:.95rem!important}
.bullets{font-size:1.1rem}
@media(max-width:900px){.split{grid-template-columns:1fr}.flow .arrow{display:none}}
@media(max-width:560px){.stats{grid-template-columns:1fr}}
`;
