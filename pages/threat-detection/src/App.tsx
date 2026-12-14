import { useEffect, useState, type ReactNode } from 'react';
import { GrafanaPanel, grafana, useQuery, useUrlState } from '@grafana/pages';
import type { QueryResult } from '@grafana/pages';

/* ---------- live-data helpers ---------- */

function firstNumber(r: QueryResult): number | undefined {
  for (const f of r.frames[0]?.fields ?? []) {
    if (f.type === 'number') {
      const v = f.values[f.values.length - 1];
      if (typeof v === 'number') return v;
    }
  }
  return undefined;
}

function stateRows(r: QueryResult): [string, number][] {
  const out: [string, number][] = [];
  for (const fr of r.frames) {
    const num = fr.fields.find((f) => f.type === 'number');
    if (!num) continue;
    const label = Object.values(num.labels ?? {})[0] ?? fr.name ?? 'total';
    const v = num.values[num.values.length - 1];
    if (typeof v === 'number') out.push([String(label), v]);
  }
  return out.sort((a, b) => b[1] - a[1]);
}

function Live({ r, children }: { r: QueryResult; children: (r: QueryResult) => ReactNode }) {
  if (r.state === 'loading') return <span className="muted">loading…</span>;
  if (r.state === 'error') return <span className="bad">query failed</span>;
  return <>{children(r)}</>;
}

/* ---------- content (synthetic, labelled illustrative) ---------- */

const SIGMA = `title: Interactive shell in a pod (illustrative)
id: 00000000-0000-0000-0000-000000000001   # synthetic id
status: experimental
logsource:
  product: kubernetes
  service: audit
detection:
  selection:
    verb: create
    objectRef.resource: pods
    objectRef.subresource: exec
  condition: selection
level: medium
tags:
  - attack.execution
  - attack.t1609`;

const LOGQL = `{job="kubernetes-audit"}
  | json
  | verb="create"
  | objectRef_resource="pods"
  | objectRef_subresource="exec"
  | user_username!~"system:.*"`;

const ALERT = `# Grafana-managed alert rule, Loki datasource (illustrative)
title: pod-exec-by-human
condition: count_over_time(<LogQL above>[5m]) > 0
for: 0m
labels: { severity: medium, mitre: T1609 }
annotations:
  summary: "{{ $labels.user_username }} opened a shell in {{ $labels.objectRef_name }}"
  runbook: docs/RUNBOOKS.md#pod-exec`;

const SILENCE = `# The rule that watches the pipeline itself
absent_over_time({job="kubernetes-audit"}[15m])`;

const TETRAGON: Record<string, string> = {
  audit: `apiVersion: cilium.io/v1alpha1
kind: TracingPolicy
metadata: { name: watch-shadow }          # illustrative
spec:
  kprobes:
    - call: security_file_open
      syscall: false
      args: [{ index: 0, type: file }]
      selectors:
        - matchArgs:
            - { index: 0, operator: Equal, values: ["/etc/shadow"] }`,
  override: `# Same policy, plus an action that makes the call fail with EPERM.
      selectors:
        - matchArgs: [{ index: 0, operator: Equal, values: ["/etc/shadow"] }]
          matchActions:
            - { action: Override, argError: -1 }`,
  sigkill: `# Strongest action: kill the process. Test in audit mode first.
          matchActions:
            - { action: Sigkill }`,
};

const CANARY = `POST /canary-hit            # webhook payload, synthetic values
{
  "token_id": "canary-0001",
  "kind": "aws-credentials",
  "source_ip": "203.0.113.7",
  "user_agent": "aws-cli/2.x",
  "seen_at": "2026-01-01T00:00:00Z"
}`;

const PHASES = [
  ['1', 'Collect', 'Audit and authenticator logs reach Loki with stable labels. Alert first on a silent pipeline.'],
  ['2', 'Detect', 'Port a handful of Sigma rules to LogQL; route to a contact point; no paging yet.'],
  ['3', 'Tune', 'Review false positives for two weeks; add allow-lists; record every change in git.'],
  ['4', 'Enforce', 'Move selected Tetragon policies from audit to Override. One policy at a time.'],
  ['5', 'Evidence', 'Export alert history and change records for the control owner.'],
];

const SOC2 = [
  ['CC7.1', 'Detect configuration changes and vulnerabilities', 'Audit-log rules, alert history', 'Verify'],
  ['CC7.2', 'Monitor components for anomalies', 'Alert rules, dashboards', 'Verify'],
  ['CC7.3', 'Evaluate security events', 'Alert state history, runbooks', 'Verify'],
  ['CC8.1', 'Authorise and track changes', 'Rules kept in Terraform and git', 'Verify'],
];

const CHECKLIST = [
  'Audit logs reach Loki with stable labels',
  'Pipeline-silent alert exists and was tested',
  'Every rule has a runbook and an owner',
  'Allow-lists reviewed after two weeks',
  'Contact points tested end to end',
  'Tetragon policies run in audit mode first',
  'Canary tokens placed and a hit tested',
  'Alert history retained for the audit period',
  'Control mapping reviewed by the control owner',
  'Links in this page checked against current docs',
];

const LINKS = [
  ['Grafana Loki: LogQL', 'https://grafana.com/docs/loki/latest/query/'],
  ['Grafana alerting', 'https://grafana.com/docs/grafana/latest/alerting/'],
  ['Send AWS logs to Grafana Cloud', 'https://grafana.com/docs/grafana-cloud/send-data/logs/'],
  ['Sigma rules', 'https://github.com/SigmaHQ/sigma'],
  ['Tetragon', 'https://tetragon.io/docs/'],
  ['Kubernetes audit logging', 'https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/'],
];

/* ---------- small components ---------- */

function Code({ code, label }: { code: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="code">
      <button
        className="copy"
        aria-label={`Copy ${label}`}
        onClick={() => {
          navigator.clipboard?.writeText(code).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {});
        }}
      >{done ? 'Copied' : 'Copy'}</button>
      <pre>{code}</pre>
    </div>
  );
}

function Tabs<T extends string>({ id, items, value, onChange }: { id: string; items: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" aria-label={id} className="tabs">
      {items.map(([k, l]) => (
        <button key={k} role="tab" aria-selected={value === k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>
      ))}
    </div>
  );
}

function Tag({ kind }: { kind: 'live' | 'illustrative' | 'verify' }) {
  const text = kind === 'live' ? 'Live query' : kind === 'illustrative' ? 'Illustrative' : 'Verify before use';
  return <span className={`tag ${kind}`}>{text}</span>;
}

/* ---------- sections ---------- */

function Architecture() {
  const box = (x: number, y: number, w: number, t: string, s: string) => (
    <g>
      <rect x={x} y={y} width={w} height={54} rx={6} fill="none" stroke="var(--grafana-page-border-strong)" />
      <text x={x + w / 2} y={y + 24} textAnchor="middle" fill="var(--grafana-page-text)" fontSize="13" fontWeight="600">{t}</text>
      <text x={x + w / 2} y={y + 42} textAnchor="middle" fill="var(--grafana-page-text-secondary)" fontSize="11">{s}</text>
    </g>
  );
  const arrow = (x1: number, x2: number, y: number) => (
    <line x1={x1} y1={y} x2={x2} y2={y} stroke="var(--grafana-page-text-secondary)" markerEnd="url(#a)" />
  );
  return (
    <svg viewBox="0 0 860 190" role="img" aria-label="Signals flow from the cluster through collectors into Loki, then to alert rules and a contact point" className="diagram">
      <defs><marker id="a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--grafana-page-text-secondary)" /></marker></defs>
      {box(10, 20, 150, 'Kubernetes audit', 'who did what')}
      {box(10, 90, 150, 'Tetragon (eBPF)', 'what ran on the node')}
      {box(10, 150, 150, 'Canary tokens', 'who touched a trap')}
      {box(250, 55, 150, 'Collector', 'Alloy / Firehose')}
      {box(490, 55, 150, 'Loki', 'labels + LogQL')}
      {box(710, 20, 140, 'Alert rules', 'Sigma → LogQL')}
      {box(710, 110, 140, 'Contact point', 'chat / on-call')}
      {arrow(160, 250, 47)}{arrow(160, 250, 117)}{arrow(160, 250, 177)}
      {arrow(400, 490, 82)}{arrow(640, 710, 47)}{arrow(780, 780, 110)}
    </svg>
  );
}

function Pipeline() {
  const total = useQuery('logTotal');
  const states = useQuery('alertStates');
  const up = useQuery('targetsUp');
  return (
    <section id="live">
      <h2>Live from this stack <Tag kind="live" /></h2>
      <p className="lead">These panels query this Grafana Cloud stack right now. They show the same kind of telemetry a detection rule would read; they are not security events.</p>
      <div className="facts">
        <div><b data-page-sources='["logTotal"]'><Live r={total}>{(r) => (firstNumber(r) ?? 0).toLocaleString()}</Live></b><span>log lines, 4 namespaces, last 15 min</span></div>
        <div><b data-page-sources='["targetsUp"]'><Live r={up}>{(r) => String(firstNumber(r) ?? 0)}</Live></b><span>scrape targets up</span></div>
        <div data-page-sources='["alertStates"]'>
          <b><Live r={states}>{(r) => String(stateRows(r).reduce((a, [, n]) => a + n, 0))}</Live></b>
          <span>alert state changes, last 6 h</span>
        </div>
      </div>
      <div className="panel" data-page-sources='["logVolume"]'>
        <GrafanaPanel binding="logVolume" pluginId="timeseries" title="Log lines per 5 min by namespace" height={260}
          options={{ legend: { displayMode: 'list', placement: 'bottom' } }} />
      </div>
      <p className="note">Silent-pipeline rule: an alert on <code>absent_over_time</code> fires when this chart goes flat, which is the failure mode that hides every other detection.</p>
    </section>
  );
}

function Detection() {
  const [tab, setTab] = useUrlState('rule', 'sigma', { description: 'Which form of the example detection rule is shown.', values: ['sigma', 'logql', 'alert', 'silence'] });
  const t = (['sigma', 'logql', 'alert', 'silence'] as const).find((x) => x === tab) ?? 'sigma';
  const code = { sigma: SIGMA, logql: LOGQL, alert: ALERT, silence: SILENCE }[t];
  return (
    <section id="layer1">
      <h2>Layer 1: Sigma rule to LogQL to alert <Tag kind="illustrative" /></h2>
      <p className="lead">One example, shown in the forms it takes on the way to an alert, plus the rule that watches the pipeline.</p>
      <Tabs id="Rule form" value={t} onChange={setTab}
        items={[['sigma', 'Sigma'], ['logql', 'LogQL'], ['alert', 'Alert rule'], ['silence', 'Pipeline silent']]} />
      <Code code={code} label={t} />
    </section>
  );
}

function Runtime() {
  const [tab, setTab] = useUrlState('tetragon', 'audit', { description: 'Which Tetragon policy variant is shown.', values: ['audit', 'override', 'sigkill'] });
  const t = (['audit', 'override', 'sigkill'] as const).find((x) => x === tab) ?? 'audit';
  return (
    <section id="layer2">
      <h2>Layer 2: Tetragon runtime events <Tag kind="illustrative" /></h2>
      <p className="lead">Observe first, then block. Each step is a change to the same policy.</p>
      <Tabs id="Policy mode" value={t} onChange={setTab} items={[['audit', 'Audit'], ['override', 'Override'], ['sigkill', 'Sigkill']]} />
      <Code code={TETRAGON[t]} label={`Tetragon ${t}`} />
    </section>
  );
}

function Canary() {
  return (
    <section id="layer3">
      <h2>Layer 3: Canary tokens <Tag kind="illustrative" /></h2>
      <p className="lead">A canary has no legitimate user, so any hit is a high-signal event. The token service posts a webhook; Grafana alerts on it.</p>
      <Code code={CANARY} label="canary webhook payload" />
      <p className="note">Values use documentation addresses (203.0.113.0/24) and a placeholder id.</p>
    </section>
  );
}

function Rollout() {
  return (
    <section id="rollout">
      <h2>Rollout in five phases</h2>
      <ol className="phases">
        {PHASES.map(([n, t, d]) => <li key={n}><b>{t}</b><span>{d}</span></li>)}
      </ol>
    </section>
  );
}

function Compliance() {
  return (
    <section id="compliance">
      <h2>SOC 2 evidence mapping <Tag kind="verify" /></h2>
      <p className="callout">This table suggests where Grafana data can support a control. It does not make a system compliant and does not guarantee that an auditor accepts it or that a detection fires. Confirm every mapping with your auditor.</p>
      <table>
        <thead><tr><th>Criterion</th><th>Intent</th><th>Possible evidence</th><th>Status</th></tr></thead>
        <tbody>{SOC2.map(([a, b, c, d]) => <tr key={a}><td>{a}</td><td>{b}</td><td>{c}</td><td>{d}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

function Checklist() {
  const [done, setDone] = useState<number[] | null>(null);
  useEffect(() => {
    grafana.userStorage.getItem('checklist').then((v) => {
      try { setDone(v ? (JSON.parse(v) as number[]) : []); } catch { setDone([]); }
    }).catch(() => setDone([]));
  }, []);
  const toggle = (i: number) => {
    const cur = done ?? [];
    const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i];
    setDone(next);
    grafana.userStorage.setItem('checklist', JSON.stringify(next)).catch(() => {});
  };
  return (
    <section id="checklist">
      <h2>Readiness checklist</h2>
      <p className="note">Progress is saved for you only, in Grafana user storage.</p>
      <ul className="check">
        {CHECKLIST.map((c, i) => (
          <li key={c}><label><input type="checkbox" disabled={done === null} checked={done?.includes(i) ?? false} onChange={() => toggle(i)} /> {c}</label></li>
        ))}
      </ul>
    </section>
  );
}

function Links() {
  return (
    <section id="links">
      <h2>Verify against current docs <Tag kind="verify" /></h2>
      <p className="lead">Product behaviour changes. Check each of these before relying on this page.</p>
      <ul className="links">{LINKS.map(([t, u]) => <li key={u}><a href={u} target="_blank" rel="noreferrer">{t}</a></li>)}</ul>
    </section>
  );
}

const TOC = [['live', 'Live data'], ['layer1', 'Sigma → LogQL'], ['layer2', 'Tetragon'], ['layer3', 'Canaries'], ['rollout', 'Rollout'], ['compliance', 'SOC 2'], ['checklist', 'Checklist'], ['links', 'Links']];

export function App() {
  return (
    <div className="shell">
      <style>{CSS}</style>
      <nav className="toc" aria-label="Sections">
        {TOC.map(([id, l]) => <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }); }}>{l}</a>)}
      </nav>
      <main>
        <header>
          <h1>Threat detection with Grafana</h1>
          <p className="lead">How cluster audit logs, runtime events and canary tokens become alerts in Grafana, with a live look at this stack's own telemetry. Rule content is illustrative and uses synthetic data.</p>
          <Architecture />
        </header>
        <Pipeline />
        <Detection />
        <Runtime />
        <Canary />
        <Rollout />
        <Compliance />
        <Checklist />
        <Links />
      </main>
    </div>
  );
}

const CSS = `
.shell{display:grid;grid-template-columns:170px minmax(0,1fr);gap:32px;max-width:1080px;margin:0 auto;padding:24px;color:var(--grafana-page-text);font-family:var(--grafana-page-font-family)}
.toc{position:sticky;top:16px;align-self:start;display:flex;flex-direction:column;gap:6px;font-size:13px}
.toc a{color:var(--grafana-page-text-secondary);text-decoration:none;padding:2px 0}
.toc a:hover{color:var(--grafana-page-text)}
main{min-width:0}
section,header{margin-bottom:40px}
h1{font-size:30px;margin:0 0 8px}
h2{font-size:19px;margin:0 0 8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.lead{color:var(--grafana-page-text-secondary);max-width:70ch;margin:0 0 16px}
.note{font-size:13px;color:var(--grafana-page-text-secondary);margin:8px 0}
.muted{color:var(--grafana-page-text-disabled)}.bad{color:var(--grafana-page-error)}
code{font-family:var(--grafana-page-font-monospace);font-size:12px}
.tag{font-size:11px;font-weight:500;padding:1px 8px;border-radius:10px;border:1px solid var(--grafana-page-border-strong);color:var(--grafana-page-text-secondary)}
.tag.live{color:var(--grafana-page-success);border-color:var(--grafana-page-success)}
.tag.verify{color:var(--grafana-page-warning);border-color:var(--grafana-page-warning)}
.diagram{width:100%;height:auto;margin-top:8px}
.facts{display:flex;gap:32px;margin:8px 0 16px;flex-wrap:wrap}
.facts div{display:flex;flex-direction:column}
.facts b{font-size:26px;font-weight:600}.facts span{font-size:12px;color:var(--grafana-page-text-secondary)}
.panel{border:1px solid var(--grafana-page-border);border-radius:var(--grafana-page-radius);overflow:hidden}
.states{list-style:none;padding:0;display:flex;gap:24px;flex-wrap:wrap;margin:12px 0 0;font-size:13px}
.states li{display:flex;gap:8px}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--grafana-page-border);margin-bottom:0}
.tabs button{background:none;border:0;border-bottom:2px solid transparent;color:var(--grafana-page-text-secondary);padding:8px 12px;cursor:pointer;font:inherit;font-size:13px}
.tabs button.on{color:var(--grafana-page-text);border-bottom-color:var(--grafana-page-primary)}
.code{position:relative;background:var(--grafana-page-surface-secondary);border-radius:var(--grafana-page-radius)}
.code pre{margin:0;padding:16px;overflow:auto;font-family:var(--grafana-page-font-monospace);font-size:12.5px;line-height:1.5}
.copy{position:absolute;top:8px;right:8px;font:inherit;font-size:12px;padding:3px 10px;border-radius:4px;border:1px solid var(--grafana-page-border-strong);background:var(--grafana-page-surface);color:var(--grafana-page-text);cursor:pointer}
.phases{padding-left:20px;display:flex;flex-direction:column;gap:10px}
.phases li span{display:block;color:var(--grafana-page-text-secondary);font-size:14px}
.callout{padding:12px 16px;background:var(--grafana-page-surface-secondary);border-radius:var(--grafana-page-radius);margin:0 0 12px;font-size:14px}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:8px;border-bottom:1px solid var(--grafana-page-border)}
th{font-weight:500;color:var(--grafana-page-text-secondary)}
.check,.links{list-style:none;padding:0;display:flex;flex-direction:column;gap:6px}
a{color:var(--grafana-page-link)}
@media(max-width:760px){.shell{grid-template-columns:1fr}.toc{position:static;flex-direction:row;flex-wrap:wrap}}
`;
