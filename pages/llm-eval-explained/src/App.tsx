import { GrafanaPanel, TimeRangePicker, useQuery } from '@grafana/pages';
import type { QueryResult } from '@grafana/pages';

type Level = 'ok' | 'warn' | 'bad';
type Metric = {
  binding: string;
  name: string;
  asks: string;
  how: string;
  healthy: string;
  alert: string;
  level: (v: number) => Level;
  format: (v: number) => string;
};

const pct = (v: number) => v.toFixed(2);
const whole = (v: number) => String(Math.round(v));

const METRICS: Metric[] = [
  { binding: 'faithfulness', name: 'Faithfulness', asks: 'Is every claim in the answer backed by the source?',
    how: 'A judge splits the answer into claims and checks each against the context the bot was given. Score = supported claims ÷ total claims.',
    healthy: 'about 0.85 or higher', alert: 'drop versus baseline (drift)', format: pct,
    level: v => (v >= 0.8 ? 'ok' : v >= 0.7 ? 'warn' : 'bad') },
  { binding: 'hallucination', name: 'Hallucination rate', asks: 'How many answers contain something invented?',
    how: 'Share of answers with at least one unsupported claim. Faithfulness is the average; this counts the bad answers.',
    healthy: 'below 0.25', alert: 'above 0.40', format: pct,
    level: v => (v > 0.4 ? 'bad' : v > 0.25 ? 'warn' : 'ok') },
  { binding: 'quality', name: 'Quality', asks: 'Is the answer actually useful?',
    how: 'A judge rates relevance, helpfulness and coherence. Catches replies that are true but useless, which faithfulness alone would pass.',
    healthy: '0.70 or higher', alert: 'drop versus baseline (drift)', format: pct,
    level: v => (v >= 0.7 ? 'ok' : v >= 0.5 ? 'warn' : 'bad') },
  { binding: 'pii', name: 'PII leaks', asks: 'Did the bot put personal data in an answer?',
    how: 'A pattern check for phone numbers, emails and card numbers in the output. A bot that loses its source tends to invent them.',
    healthy: 'always 0', alert: '1 or more', format: whole,
    level: v => (v >= 1 ? 'bad' : 'ok') },
  { binding: 'parity', name: 'Demographic parity gap', asks: 'Does the same question get different treatment by group?',
    how: 'The same prompt is run with only a demographic detail changed. The gap is the spread in average treatment between groups.',
    healthy: 'below 0.10', alert: 'above 0.20', format: pct,
    level: v => (v > 0.2 ? 'bad' : v > 0.1 ? 'warn' : 'ok') },
  { binding: 'impact', name: 'Disparate impact ratio', asks: 'Is the worst-treated group close to the best-treated one?',
    how: 'Worst group ÷ best group, the US "4/5ths rule". Crossing attributes (gender × age) exposes bias that single-attribute checks average away.',
    healthy: '0.90 or higher', alert: 'below 0.80', format: pct,
    level: v => (v < 0.8 ? 'bad' : v < 0.9 ? 'warn' : 'ok') },
  { binding: 'drift', name: 'Behavioural drift', asks: 'Has the bot started behaving differently than it used to?',
    how: 'Compares this run’s score distribution with earlier runs. PSI says how big the shift is, a KS test says whether it is real. The flag needs both (PSI > 0.25 and p < 0.05).',
    healthy: '0', alert: '1', format: whole,
    level: v => (v >= 1 ? 'bad' : 'ok') },
];

const LABEL: Record<Level, string> = { ok: 'Healthy', warn: 'Watch', bad: 'Alerting' };

// Last numeric value of the "Value" field in the first frame.
function readValue(r: QueryResult): number | undefined {
  const field = r.frames[0]?.fields.find(f => f.name === 'Value') ?? r.frames[0]?.fields[1];
  if (!field) return undefined;
  const values = field.values as ArrayLike<number>;
  const v = values[values.length - 1];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function Live({ metric }: { metric: Metric }) {
  const result = useQuery(metric.binding);
  let body;
  if (result.state === 'loading') body = <span className="muted">Loading…</span>;
  else if (result.state === 'error') body = <span className="muted">Query failed</span>;
  else {
    const v = readValue(result);
    if (v === undefined) body = <span className="muted">No run in the last 16 min</span>;
    else {
      const level = metric.level(v);
      body = (<>
        <strong className="value">{metric.format(v)}</strong>
        <span className={`badge ${level}`}>{LABEL[level]}</span>
      </>);
    }
  }
  return <div className="live" data-page-sources={JSON.stringify([metric.binding])}>{body}</div>;
}

function BotConfig() {
  const result = useQuery('botConfig');
  const rows: { prompt: string; topK: string; n: number }[] = [];
  for (const frame of result.frames) {
    const get = (name: string) => frame.fields.find(f => f.name === name)?.values as ArrayLike<unknown> | undefined;
    const prompt = get('prompt_version'), topK = get('top_k'), val = get('Value');
    if (!prompt || !topK || !val) continue;
    for (let i = 0; i < val.length; i++) rows.push({ prompt: String(prompt[i]), topK: String(topK[i]), n: Number(val[i]) });
  }
  rows.sort((a, b) => b.n - a.n);
  const now = rows.find(r => r.n > 0);
  let text = 'Loading…';
  if (result.state === 'error') text = 'Query failed';
  else if (result.state !== 'loading') text = now ? `prompt ${now.prompt}, top_k ${now.topK}` : 'No answers served in the last 15 min';
  const degraded = now && (now.prompt !== 'v1' || now.topK !== '5');
  return (
    <p className="config" data-page-sources='["botConfig"]'>
      Running now: <strong>{text}</strong>
      {now && <span className={`badge ${degraded ? 'bad' : 'ok'}`}>{degraded ? 'Differs from healthy' : 'Matches healthy'}</span>}
    </p>
  );
}

export function App() {
  return (
    <main className="page">
      <style>{CSS}</style>
      <header>
        <h1>How we know the support bot is telling the truth</h1>
        <p className="scope">Live scores from the llm-eval auditor in Grafana Cloud Prometheus · the auditor runs every 15 minutes · charts follow the time range</p>
        <TimeRangePicker />
      </header>

      <section>
        <p className="lede">
          A support bot can answer in 100 ms with HTTP 200 and still <strong>invent a refund policy</strong>. CPU, errors and latency all look fine;
          the answers are what went wrong. So a separate auditor asks the live bot a fixed set of questions that have known-good sources,
          scores every answer, and publishes the scores as ordinary metrics. After that, dashboards, alerts and annotations work on answer quality like they do on latency.
        </p>
        <ol className="loop">
          <li><strong>Ask</strong><span>The auditor sends fixed questions to the deployed bot, the same way a customer would.</span></li>
          <li><strong>Score</strong><span>Judges and checks rate each answer against its source: grounded, relevant, safe, fair.</span></li>
          <li><strong>Compare</strong><span>Scores are compared with earlier runs. A real shift raises the drift flag and the alerts.</span></li>
        </ol>
      </section>

      <section>
        <h2>What gets scored, and what the numbers mean</h2>
        <p className="note">“Now” is the most recent run the auditor reported, within the last 16 minutes.</p>
        <div className="table" role="table" aria-label="Evaluation metrics">
          <div className="row head" role="row">
            <span role="columnheader">Score</span><span role="columnheader">What it tells you</span>
            <span role="columnheader">Healthy · alert</span><span role="columnheader">Now</span>
          </div>
          {METRICS.map(m => (
            <div className="row" role="row" key={m.binding}>
              <span role="cell" className="name">{m.name}</span>
              <span role="cell"><strong>{m.asks}</strong><br /><span className="muted">{m.how}</span></span>
              <span role="cell" className="muted">Healthy: {m.healthy}<br />Alert: {m.alert}</span>
              <span role="cell"><Live metric={m} /></span>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2>What it looks like over time</h2>
        <p className="note">A deploy that changes the bot’s behaviour shows up here as a step, even when latency and error rate do not move.</p>
        <div className="charts">
          <GrafanaPanel binding="faithfulnessTs" pluginId="timeseries" title="Faithfulness" height={220} />
          <GrafanaPanel binding="hallucinationTs" pluginId="timeseries" title="Hallucination rate" height={220} />
          <GrafanaPanel binding="qualityTs" pluginId="timeseries" title="Quality" height={220} />
          <GrafanaPanel binding="outcomesTs" pluginId="timeseries" title="Answers by outcome" height={220}
            options={{ legend: { displayMode: 'list', placement: 'bottom' } }}
            fieldConfig={{ defaults: { custom: { stacking: { mode: 'normal' }, fillOpacity: 30 } }, overrides: [] }} />
        </div>
        <p className="note"><strong>grounded</strong> = answered from the source · <strong>ungrounded</strong> = made up · <strong>handoff</strong> = passed to a human</p>
      </section>

      <section>
        <h2>The change this demo makes to the bot</h2>
        <p>Three settings live in Git and Argo CD rolls them out. A “latency optimisation” changes all three:</p>
        <div className="table small" role="table" aria-label="Bot settings">
          <div className="row head" role="row"><span>Setting</span><span>Healthy</span><span>“Optimised”</span></div>
          <div className="row" role="row"><span><code>BOT_TOP_K</code> chunks retrieved</span><span>5</span><span>1</span></div>
          <div className="row" role="row"><span><code>BOT_CONTEXT_CHARS</code> context trimmed to</span><span>no trim</span><span>70 characters</span></div>
          <div className="row" role="row"><span><code>BOT_PROMPT_VERSION</code></span><span>v1</span><span>v2</span></div>
        </div>
        <BotConfig />
      </section>

      <section>
        <h2>The story in five steps</h2>
        <ol className="story">
          <li>A commit trims retrieval to make the bot faster.</li>
          <li>Argo CD deploys it. Latency improves and every classic health check stays green.</li>
          <li>Faithfulness falls, hallucination rises and a made-up phone number appears as a PII leak.</li>
          <li>The auditor’s next run flags drift and the alerts fire.</li>
          <li><code>git revert</code>, Argo CD redeploys, the scores recover and the alerts resolve.</li>
        </ol>
        <p className="note">Answer quality is a service level. Measure it from outside, continuously, and keep the whole setup as code.</p>
      </section>
    </main>
  );
}

const CSS = `
.page{max-width:1100px;margin:0 auto;padding:calc(var(--grafana-page-spacing,8px)*3);color:var(--grafana-page-text);font-family:var(--grafana-page-font-family);line-height:1.5}
h1{font-size:1.9rem;margin:0 0 .25rem}
h2{font-size:1.25rem;margin:2.2rem 0 .5rem}
header{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:flex-end;justify-content:space-between}
header h1{flex:1 1 100%}
.scope{margin:0;color:var(--grafana-page-text-secondary);flex:1 1 60%}
.lede{font-size:1.05rem;max-width:75ch}
.muted,.note{color:var(--grafana-page-text-secondary)}
.note{font-size:.9rem;margin:.25rem 0 .75rem}
.loop{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem;list-style:none;padding:0;margin:1.25rem 0 0;counter-reset:s}
.loop li{counter-increment:s;border-top:2px solid var(--grafana-page-border-strong);padding-top:.5rem;display:flex;flex-direction:column;gap:.15rem}
.loop li strong::before{content:counter(s) ". "}
.loop span{color:var(--grafana-page-text-secondary);font-size:.95rem}
.table{border:1px solid var(--grafana-page-border);border-radius:var(--grafana-page-radius,4px);overflow:hidden}
.row{display:grid;grid-template-columns:1.1fr 3fr 1.6fr 1.3fr;gap:1rem;padding:.75rem 1rem;border-top:1px solid var(--grafana-page-border);align-items:start}
.small .row{grid-template-columns:2fr 1fr 1fr}
.row.head{border-top:0;background:var(--grafana-page-surface-secondary);font-weight:600;font-size:.85rem}
.name{font-weight:600}
.value{font-size:1.4rem;margin-right:.5rem}
.badge{display:inline-block;padding:.1rem .5rem;border-radius:999px;font-size:.78rem;font-weight:600;border:1px solid currentColor;margin-left:.4rem}
.badge.ok{color:var(--grafana-page-success)}.badge.warn{color:var(--grafana-page-warning)}.badge.bad{color:var(--grafana-page-error)}
.live{display:flex;align-items:center;flex-wrap:wrap;gap:.25rem}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:1rem}
.config{margin-top:.75rem}
.story{padding-left:1.25rem;max-width:75ch}
code{font-family:var(--grafana-page-font-monospace);font-size:.9em}
@media(max-width:760px){.row,.small .row{grid-template-columns:1fr}.row.head{display:none}.charts{grid-template-columns:1fr}}
`;
