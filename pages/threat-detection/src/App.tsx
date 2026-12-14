import { useEffect, useState, type ReactNode } from 'react';
import { GrafanaPanel, grafana, useQuery, useUrlState } from '@grafana/pages';
import type { QueryResult } from '@grafana/pages';

/* ---------- live-data helpers ---------- */

function lastNumber(r: QueryResult): number | undefined {
  for (const f of r.frames[0]?.fields ?? []) {
    if (f.type === 'number') {
      const v = f.values[f.values.length - 1];
      if (typeof v === 'number') return v;
    }
  }
  return undefined;
}

/** Renders `ok(value)` when the query returned data, `empty` when it returned none. */
function Live({ r, ok, empty }: { r: QueryResult; ok: (n: number) => ReactNode; empty: string }) {
  if (r.state === 'loading') return <span className="muted">loading…</span>;
  if (r.state === 'error') return <span className="bad">query failed</span>;
  const n = lastNumber(r);
  return n === undefined ? <span className="muted">{empty}</span> : <>{ok(n)}</>;
}

/* ---------- content: all data synthetic, IPs from 203.0.113.0/24 ---------- */

const SCRIPT_PUSH = `import base64, json, os, time, urllib.request

URL = os.environ["LOKI_URL"]
AUTH = base64.b64encode(
    f'{os.environ["LOKI_USER"]}:{os.environ["LOKI_TOKEN"]}'.encode()
).decode()

def push(job, events):
    """Send a list of dicts as JSON log lines under one stream."""
    now = time.time_ns()
    values = [[str(now + i), json.dumps(e)] for i, e in enumerate(events)]
    body = json.dumps({"streams": [{"stream": {"job": job, "env": "demo"},
                                    "values": values}]}).encode()
    req = urllib.request.Request(URL, body, {
        "Content-Type": "application/json",
        "Authorization": "Basic " + AUTH})
    urllib.request.urlopen(req).read()`;

const ENV = `export LOKI_URL="https://<your-loki-host>/loki/api/v1/push"
export LOKI_USER="<your-loki-user-id>"
export LOKI_TOKEN="<token-with-logs:write>"   # keep in env vars, never in files or slides`;

const S1_SIGMA = `title: Failed login
name: failed_login
logsource: { product: demo, service: auth }
detection:
  selection: { event: login_failed }
  condition: selection
---
title: Brute force
correlation:
  type: event_count
  rules: [failed_login]
  group-by: [src_ip]
  timespan: 5m
  condition: { gte: 10 }
level: medium
tags: [attack.credential_access, attack.t1110]
# Unconfirmed: whether the Sigma Loki backend handles correlation rules.
# Present this as the idea; the LogQL tabs are what actually runs.`;

const S1_A = `# Rule A: the burst. Query A returns the count per IP.
# Add a Threshold expression B (input A, is above 9) as the alert condition.
# Do not put the threshold in the query: an empty result would show No Data.
sum by (src_ip) (
  count_over_time({job="demo-auth"} | json | event="login_failed" [5m]))`;

const S1_B = `# Rule B: the burst followed by a success from the same IP (severity=critical).
# Threshold expression: is above 0.
sum by (src_ip) (
  count_over_time({job="demo-auth"} | json | event="login_failed" [5m])) > 9
and
sum by (src_ip) (
  count_over_time({job="demo-auth"} | json | event="login_success" [5m])) > 0`;

const S1_ATTACK = `import time
from push_logs import push

ATTACKER = "203.0.113.45"

# normal traffic first, so the alert is not the only thing in the panel
push("demo-auth", [
    {"event": "login_success", "src_ip": "203.0.113.10", "user": "alice"},
    {"event": "login_success", "src_ip": "203.0.113.11", "user": "bruno"},
    {"event": "login_failed",  "src_ip": "203.0.113.12", "user": "chloe"},
])

# 15 failures from one IP over ~30 seconds
for i in range(15):
    push("demo-auth", [{"event": "login_failed", "src_ip": ATTACKER,
                        "user": f"user{i % 4}", "path": "/api/login", "status": 401}])
    time.sleep(2)

# then a success from the same IP
push("demo-auth", [{"event": "login_success", "src_ip": ATTACKER,
                    "user": "user2", "path": "/api/login", "status": 200}])`;

const S2_POLICY = `apiVersion: audit.k8s.io/v1
kind: Policy
omitStages: ["RequestReceived"]
rules:
  - level: Metadata
    resources:
      - group: ""
        resources: ["pods/exec", "secrets"]
  - level: None          # drops everything else: this is also the cost story`;

const S2_ALLOY = `local.file_match "audit" {
  path_targets = [{ __path__ = "/tmp/kind-audit/audit.log", job = "kubernetes-audit", env = "demo" }]
}

loki.source.file "audit" {
  targets    = local.file_match.audit.targets
  forward_to = [loki.write.cloud.receiver]
}

loki.write "cloud" {
  endpoint {
    url = env("LOKI_URL")
    basic_auth {
      username = env("LOKI_USER")
      password = env("LOKI_TOKEN")
    }
  }
}`;

const S2_RULE = `# Match create and get: newer kubectl can open exec over a WebSocket,
# which the API server records as get. Keep only the verb your version emits
# if you prefer a tighter rule.
sum by (user_username, objectRef_namespace) (
  count_over_time(
    {job="kubernetes-audit"} | json
      | verb=~"create|get"
      | objectRef_resource="pods" | objectRef_subresource="exec"
      [5m]))`;

const S2_TRIGGER = `kubectl run demo-web --image=nginx --restart=Never
kubectl wait --for=condition=Ready pod/demo-web
kubectl exec -it demo-web -- sh`;

const S2_FALLBACK = `from push_logs import push

push("kubernetes-audit", [{
    "verb": "create",
    "user": {"username": "demo-dev@example.com"},
    "objectRef": {"resource": "pods", "subresource": "exec",
                  "namespace": "prod", "name": "demo-web"},
    "sourceIPs": ["203.0.113.77"],
}])`;

const G_DROP = `loki.process "trim" {
  forward_to = [loki.write.cloud.receiver]
  stage.drop {
    expression = ".*GET /healthz.*"
  }
}`;

const G_VOLUME = `sum by (job) (bytes_over_time({job=~"demo-auth|kubernetes-audit"}[1h]))`;
const G_SILENCE = `absent_over_time({job="kubernetes-audit"}[15m])
# threshold: is above 0. No Data handling: Normal, on every rule including this one.`;

const RUN_OF_SHOW: [string, string, string, string][] = [
  ['0–2', 'Frame', 'Sources, Alloy, Loki, alert rules, IRM on one slide or Explore view', 'One pipeline, one query language'],
  ['2–9', 'Scenario 1: brute force', '15 failed logins, then a success, from one IP; alert fires', 'A rule counts events over time; the second rule catches the success'],
  ['9–14', 'Scenario 2: exec into a pod', 'kubectl exec appears as a Kubernetes audit event and an alert', 'Audit logs reveal what API logs alone do not'],
  ['14–18', 'Scenario 3: respond', 'Alert routes to IRM, escalates, then Grafana Assistant investigates', 'From signal to answer without clicking through dashboards'],
  ['18–20', 'Cost guardrails', 'Log volume panel, filter at source, pipeline-silence alert', 'Detection should not blow the log budget'],
];

const SETUP: [string, string, string][] = [
  ['Grafana Cloud stack', 'Loki, Alerting, IRM and Grafana Assistant enabled (check your entitlements)', 'All'],
  ['Access policy token', 'Scope: logs write. Environment variables only', '1, 2'],
  ['Local cluster', 'kind or minikube with Kubernetes API audit logging on', '2'],
  ['Alloy', 'Runs on your laptop and tails the audit log file', '2'],
  ['Synthetic log script', 'Python, standard library only', '1, 2 fallback'],
  ['Folder and labels', 'Folder Security detections; labels team=platform-sec, severity, source=sigma', '1, 2, 3'],
];

const PROMPTS: [string, string][] = [
  ['Which source IPs had more than 10 failed logins in the last 15 minutes, and did any of them log in successfully?', 'A table or sentence naming 203.0.113.45'],
  ['Show the failed and successful logins from 203.0.113.45 over time.', 'A time series or log panel it can pin to a dashboard'],
  ['What usernames did 203.0.113.45 try?', 'The user0 to user3 values from the script'],
];

const TALK: [string, string][] = [
  ['Frame', 'Everything lands in Loki, so one query language and one alerting model cover all of it.'],
  ['Scenario 1', 'One failed login is normal. Ten from one IP in five minutes is a pattern. A success after that is the one you page for.'],
  ['Scenario 2', 'Your application logs cannot tell you someone opened a shell in a pod. The audit log can.'],
  ['Scenario 3', 'The responder starts with a question already answered, and the result goes on a dashboard.'],
  ['Guardrails', 'You decide what is logged, what is stored, and you get told if the pipeline goes quiet.'],
];

const OBJECTIONS: [string, string][] = [
  ['Is this a replacement for our cloud security posture scanning?', 'No. Grafana does not do posture or compliance scanning. This is detection on logs and runtime events, and it complements a posture tool.'],
  ['What will it do to our log bill?', 'Show the guardrails scene. Start with a few rules and measure the volume before adding more.'],
  ['Who maintains the rules?', 'Rules live in Git and deploy from CI, so changes go through pull requests. Tuning is an ongoing job, and the first weeks need a review slot.'],
  ['Does it work across our stacks?', 'Use labels and one notification policy tree. Test role-based access on a single stack before adding more stacks.'],
  ['Can the AI block an attack?', 'No. The Assistant helps investigate. Blocking is a separate decision and needs separate controls.'],
];

const OPEN_QUESTIONS = [
  'Confirm with the customer which of the three scenarios matters most; cut the others to one slide if time is short.',
  'With real traffic you would exclude shared NAT addresses and service accounts. Mention it once, do not build it.',
  'Does the customer run managed Kubernetes on AWS? Then real audit logs come from the cloud provider export and Alloy is replaced by a forwarder. Say it in one sentence.',
  'The customer mentioned agents automating supervision. Ask what they expect an agent to do on a security alert before promising more than the Assistant.',
  'Check which IRM notification channels the plan includes before promising SMS.',
  'Adaptive Logs needs weeks of real data; mention it, do not demo it, and check availability on the stack first.',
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

function Tag({ kind }: { kind: 'live' | 'synthetic' | 'unverified' | 'verified' }) {
  const text = kind === 'live' ? 'Live query' : kind === 'synthetic' ? 'Synthetic data' : kind === 'verified' ? 'Measured' : 'Unverified';
  return <span className={`tag ${kind}`}>{text}</span>;
}

function Steps({ items }: { items: ReactNode[] }) {
  return <ol className="steps">{items.map((s, i) => <li key={i}>{s}</li>)}</ol>;
}

function useTab<T extends string>(key: string, values: readonly T[], description: string): [T, (v: T) => void] {
  const [raw, set] = useUrlState(key, values[0], { description, values: [...values] });
  const v = values.find((x) => x === raw) ?? values[0];
  return [v, set as (v: T) => void];
}

/* ---------- sections ---------- */

function Pipeline() {
  const box = (x: number, y: number, w: number, t: string, s: string) => (
    <g>
      <rect x={x} y={y} width={w} height={54} rx={6} fill="none" stroke="var(--grafana-page-border-strong)" />
      <text x={x + w / 2} y={y + 24} textAnchor="middle" fill="var(--grafana-page-text)" fontSize="13" fontWeight="600">{t}</text>
      <text x={x + w / 2} y={y + 42} textAnchor="middle" fill="var(--grafana-page-text-secondary)" fontSize="11">{s}</text>
    </g>
  );
  const arrow = (x1: number, y1: number, x2: number, y2: number) => (
    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--grafana-page-text-secondary)" markerEnd="url(#a)" />
  );
  return (
    <svg viewBox="0 0 900 150" role="img" aria-label="Synthetic logs and Kubernetes audit logs flow through Alloy into Loki, then to alert rules, then to IRM and Grafana Assistant" className="diagram">
      <defs><marker id="a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--grafana-page-text-secondary)" /></marker></defs>
      {box(5, 15, 150, 'push_logs.py', 'synthetic auth events')}
      {box(5, 80, 150, 'Kubernetes audit', 'kind + audit policy')}
      {box(215, 80, 120, 'Alloy', 'tails audit.log')}
      {box(395, 47, 120, 'Loki', 'LogQL')}
      {box(575, 47, 130, 'Alert rules', 'Sigma-style')}
      {box(765, 15, 130, 'IRM', 'page + escalate')}
      {box(765, 80, 130, 'Assistant', 'investigate')}
      {arrow(155, 42, 395, 70)}{arrow(155, 107, 215, 107)}{arrow(335, 107, 395, 85)}
      {arrow(515, 74, 575, 74)}{arrow(705, 66, 765, 44)}{arrow(705, 82, 765, 107)}
    </svg>
  );
}

function Frame() {
  return (
    <section id="frame">
      <h2>Run of show, 20 minutes</h2>
      <table>
        <thead><tr><th>Min</th><th>Scene</th><th>What the audience sees</th><th>Message</th></tr></thead>
        <tbody>{RUN_OF_SHOW.map((r) => <tr key={r[1]}>{r.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
      </table>
    </section>
  );
}

function Setup() {
  const alerts = useQuery('alertStates');
  return (
    <section id="setup">
      <h2>Setup, about 90 minutes the first time</h2>
      <table>
        <thead><tr><th>Piece</th><th>What to use</th><th>Used in</th></tr></thead>
        <tbody>{SETUP.map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
      </table>
      <p className="note">All IP addresses come from the documentation range 203.0.113.0/24 and all usernames are invented. This stack has recorded{' '}
        <b data-page-sources='["alertStates"]'><Live r={alerts} ok={(n) => n.toLocaleString()} empty="no" /></b> alert state changes in the last 6 hours.</p>
      <Code code={ENV} label="environment variables" />
      <Code code={SCRIPT_PUSH} label="push_logs.py" />
    </section>
  );
}

function Scenario1() {
  const [tab, setTab] = useTab('s1', ['sigma', 'ruleA', 'ruleB', 'attack'] as const, 'Which part of scenario 1 is shown.');
  const code = { sigma: S1_SIGMA, ruleA: S1_A, ruleB: S1_B, attack: S1_ATTACK }[tab];
  const now = useQuery('failedLoginsNow');
  return (
    <section id="s1-brute">
      <h2>Scenario 1: brute force on login traffic <Tag kind="synthetic" /></h2>
      <p className="lead">Ten or more failed logins from one IP in five minutes raises a medium alert; a success from that IP raises a critical one. One failed login is noise, a count over time is a detection.</p>
      <Tabs id="Scenario 1" value={tab} onChange={setTab}
        items={[['sigma', '1 · Sigma'], ['ruleA', '2 · LogQL, rule A'], ['ruleB', '2 · LogQL, rule B'], ['attack', '4 · Attack script']]} />
      <Code code={code} label={tab} />
      {tab === 'sigma' && <p className="note"><Tag kind="unverified" /> Whether the Sigma Loki backend handles correlation rules is unconfirmed.</p>}
      <h3>3 · Create the alert rules</h3>
      <Steps items={[
        'Alerting, Alert rules, New rule. Name: Brute force: failed logins per IP.',
        'Query A on your Loki data source, instant, last 5 minutes. Add a Threshold expression B (input A, is above 9) and set it as the condition.',
        'Folder Security detections, evaluate every 1 minute, pending period 0m.',
        'Labels: severity=medium, team=platform-sec, source=sigma, attack=T1110.',
        'Summary: Brute force from {{ $labels.src_ip }}. Add a runbook URL.',
        'No Data handling: Normal. Repeat for rule B with severity=critical, the AND query, and threshold is above 0.',
      ]} />
      <h3>5 · While it runs <Tag kind="live" /></h3>
      <p className="lead">Open Explore with <code>{`{job="demo-auth"} | json | src_ip="203.0.113.45"`}</code>, then the metric version. Rule A goes Pending then Firing in about two evaluation cycles; rule B follows once the success lands.</p>
      <div className="facts">
        <div><b data-page-sources='["failedLoginsNow"]'><Live r={now} ok={(n) => String(n)} empty="no data" /></b><span>most failed logins from one IP, last 5 min (rule fires above 9)</span></div>
      </div>
      <div className="panel" data-page-sources='["failedLogins"]'>
        <GrafanaPanel binding="failedLogins" pluginId="timeseries" title="Failed logins per source IP, 5 min windows" height={240}
          options={{ legend: { displayMode: 'list', placement: 'bottom' } }} />
      </div>
      <p className="note">Empty until <code>attack_bruteforce.py</code> has run against this stack in the visible time range. Nothing is substituted when there is no data.</p>
    </section>
  );
}

function Scenario2() {
  const [tab, setTab] = useTab('s2', ['policy', 'alloy', 'rule', 'trigger', 'fallback'] as const, 'Which part of scenario 2 is shown.');
  const code = { policy: S2_POLICY, alloy: S2_ALLOY, rule: S2_RULE, trigger: S2_TRIGGER, fallback: S2_FALLBACK }[tab];
  const exec = useQuery('execEventsNow');
  return (
    <section id="s2-exec">
      <h2>Scenario 2: exec into a pod <Tag kind="synthetic" /></h2>
      <p className="lead">An interactive shell opened through the API server produces an audit event within seconds, and one alert rule catches it. Application logs never show this.</p>
      <Tabs id="Scenario 2" value={tab} onChange={setTab}
        items={[['policy', '1 · Audit policy'], ['alloy', '2 · Alloy'], ['rule', '3 · Rule'], ['trigger', '4 · Trigger'], ['fallback', 'Synthetic fallback']]} />
      <Code code={code} label={tab} />
      {tab === 'alloy' && <p className="note">Create a kind cluster whose API server uses <code>--audit-policy-file</code> and <code>--audit-log-path</code> (kubeadmConfigPatches and extraMounts). <Tag kind="unverified" /> The exact fields depend on your kind version; test the day before.</p>}
      {tab === 'rule' && <p className="note">Threshold above 0, every 1 minute, labels severity=medium, team=platform-sec, source=sigma, attack=T1609, summary: Exec into a pod by {'{{ $labels.user_username }}'} in {'{{ $labels.objectRef_namespace }}'}.</p>}
      {tab === 'trigger' && <p className="note">In Explore, show the raw audit line and point at <code>user.username</code>, <code>objectRef.resource</code>, <code>objectRef.subresource</code>, then the alert firing.</p>}
      {tab === 'fallback' && <p className="note">One fabricated audit event with the same field names. The rule cannot tell the difference.</p>}
      <div className="facts">
        <div><b data-page-sources='["execEventsNow"]'><Live r={exec} ok={(n) => String(n)} empty="none yet" /></b><span>pod exec events in kubernetes-audit, last 15 min</span></div>
      </div>
    </section>
  );
}

function Scenario3() {
  return (
    <section id="s3-respond">
      <h2>Scenario 3: respond and investigate</h2>
      <p className="lead">The critical alert pages on-call, escalates if nobody acknowledges, and Grafana Assistant answers the first investigation questions.</p>
      <h3>Routing and escalation</h3>
      <Steps items={[
        'Alerting, Notification policies: add a child policy matching team = platform-sec and severity = critical, contact point = your IRM integration. Keep the default policy.',
        'In IRM, create an escalation chain: step 1 notify yourself in Slack or push, wait 5 minutes, step 2 notify a second person by SMS or phone.',
        'Add a Slack contact point for severity = medium so the audience sees both routes.',
        'Send the rule B alert to the on-call schedule.',
      ]} />
      <h3>Run order</h3>
      <Steps items={[
        'Trigger scenario 1 again, or leave rule B Firing from the earlier run.',
        'Show the page arriving on your phone or in Slack, then acknowledge it in IRM.',
        'Open the alert and ask Grafana Assistant the prompts below, one at a time.',
        'Pin the best answer to a new dashboard called Security investigation.',
      ]} />
      <table>
        <thead><tr><th>Prompt</th><th>What you expect</th></tr></thead>
        <tbody>{PROMPTS.map(([p, e]) => <tr key={p}><td>{p}</td><td>{e}</td></tr>)}</tbody>
      </table>
      <p className="callout">Assistant answers vary between runs. Run all three prompts twice the day before and keep a screenshot of a good answer. If a prompt misbehaves live, use the same LogQL in Explore and say the Assistant writes that query for you.</p>
    </section>
  );
}

function Guardrails() {
  const sil = useQuery('silenceNow');
  return (
    <section id="guardrails">
      <h2>Cost guardrails <Tag kind="live" /></h2>
      <p className="lead">Detection costs log volume. You control it before collection, before storage, and in the alert itself.</p>
      <Steps items={[
        <>Filter at the source: the audit policy in scenario 2 logs only <code>pods/exec</code> and <code>secrets</code>.</>,
        'Drop before storage: a loki.process stage discards noise before Loki, for example health checks.',
        'Show the volume: the panel below, read aloud.',
        'Alert on silence: if the pipeline stops, every detection goes blind. Create this rule first in a real rollout.',
      ]} />
      <Code code={G_DROP} label="Alloy drop stage" />
      <div className="panel" data-page-sources='["volumeByJob"]'>
        <GrafanaPanel binding="volumeByJob" pluginId="timeseries" title="Bytes logged per hour by demo stream" height={220} unit="bytes"
          options={{ legend: { displayMode: 'list', placement: 'bottom' } }} />
      </div>
      <Code code={G_VOLUME} label="volume query" />
      <Code code={G_SILENCE} label="silence rule" />
      <p className="note">Right now the silence query returns{' '}
        <b data-page-sources='["silenceNow"]'><Live r={sil} ok={(n) => String(n)} empty="no series (audit logs are flowing)" /></b>.
        With No Data handling set to Normal, no series means logs are flowing. Grafana documents that a metric query with no matching lines returns no series, which evaluates as No Data.</p>
    </section>
  );
}

function TalkTrack() {
  return (
    <section id="talk">
      <h2>Talk track and objections</h2>
      <table>
        <thead><tr><th>Scene</th><th>Say this</th></tr></thead>
        <tbody>{TALK.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody>
      </table>
      <h3>Likely objections</h3>
      <table>
        <thead><tr><th>Objection</th><th>Answer</th></tr></thead>
        <tbody>{OBJECTIONS.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

function Questions() {
  const [done, setDone] = useState<number[] | null>(null);
  useEffect(() => {
    grafana.userStorage.getItem('openq').then((v) => {
      try { setDone(v ? (JSON.parse(v) as number[]) : []); } catch { setDone([]); }
    }).catch(() => setDone([]));
  }, []);
  const toggle = (i: number) => {
    const cur = done ?? [];
    const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i];
    setDone(next);
    grafana.userStorage.setItem('openq', JSON.stringify(next)).catch(() => {});
  };
  return (
    <section id="open">
      <h2>Open questions before the demo</h2>
      <p className="note">Ticks are saved for you only, in Grafana user storage.</p>
      <ul className="check">
        {OPEN_QUESTIONS.map((q, i) => (
          <li key={q}><label><input type="checkbox" disabled={done === null} checked={done?.includes(i) ?? false} onChange={() => toggle(i)} /> {q}</label></li>
        ))}
      </ul>
    </section>
  );
}

/* ---------- client view: visuals ---------- */

const STOPS: { id: string; label: string; sub: string; scene: string; text: string }[] = [
  { id: 'sources', label: 'Sources', sub: 'logins, audit', scene: 'Scenarios 1 and 2', text: 'Application login events and Kubernetes audit events. In the demo both are synthetic, so nothing real is exposed and the run can be repeated.' },
  { id: 'alloy', label: 'Alloy', sub: 'collect + trim', scene: 'Scenario 2, guardrails', text: 'Tails the audit file and drops noise before it is stored. This is the first of three places where you control log volume.' },
  { id: 'loki', label: 'Loki', sub: 'one query language', scene: 'All scenarios', text: 'Every signal lands in one place and is queried with LogQL, so a rule written for logins works the same way for audit events.' },
  { id: 'rules', label: 'Alert rules', sub: 'Sigma idea, LogQL runs', scene: 'Scenarios 1 and 2', text: 'A Sigma-style description becomes a Grafana alert rule. A count over time is a detection; a second rule catches a success after the burst.' },
  { id: 'irm', label: 'IRM', sub: 'page + escalate', scene: 'Scenario 3', text: 'The critical alert pages the on-call person and escalates if nobody acknowledges it. Medium alerts go to a chat channel.' },
  { id: 'assistant', label: 'Assistant', sub: 'first answers', scene: 'Scenario 3', text: 'Grafana Assistant answers the first investigation questions and the result is pinned to a dashboard. It investigates; it does not block anything.' },
];

function StoryMap() {
  const [stop, setStop] = useTab('stop', ['sources', 'alloy', 'loki', 'rules', 'irm', 'assistant'] as const, 'Which stop of the signal path is highlighted.');
  const cur = STOPS.find((s) => s.id === stop) ?? STOPS[0];
  const W = 900, step = W / STOPS.length;
  return (
    <section id="map">
      <h2>One signal path, from log line to answer</h2>
      <p className="lead">Select a stop to see what it does in the demo.</p>
      <svg viewBox={`0 0 ${W} 120`} className="diagram" role="group" aria-label="Signal path">
        <line x1={step / 2} y1="50" x2={W - step / 2} y2="50" stroke="var(--grafana-page-border-strong)" strokeWidth="2" />
        {STOPS.map((s, i) => {
          const x = step / 2 + i * step, on = s.id === stop;
          return (
            <g key={s.id} role="button" tabIndex={0} aria-label={s.label} aria-pressed={on} style={{ cursor: 'pointer' }}
              onClick={() => setStop(s.id as typeof stop)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setStop(s.id as typeof stop); }}>
              <circle cx={x} cy="50" r={on ? 18 : 12} fill={on ? 'var(--grafana-page-primary)' : 'var(--grafana-page-surface)'} stroke="var(--grafana-page-primary)" strokeWidth="2" />
              <text x={x} y="92" textAnchor="middle" fontSize="14" fontWeight={on ? 700 : 500} fill="var(--grafana-page-text)">{s.label}</text>
              <text x={x} y="110" textAnchor="middle" fontSize="11" fill="var(--grafana-page-text-secondary)">{s.sub}</text>
            </g>
          );
        })}
      </svg>
      <p className="detail" aria-live="polite"><b>{cur.label}</b> <span className="muted">· {cur.scene}</span><br />{cur.text}</p>
    </section>
  );
}

const TACTICS: [string, string | null, string | null][] = [
  ['Initial access', null, null], ['Execution', 'T1609', 's2-exec'], ['Persistence', null, null], ['Privilege escalation', null, null],
  ['Defense evasion', null, null], ['Credential access', 'T1110', 's1-brute'], ['Discovery', null, null], ['Lateral movement', null, null],
  ['Collection', null, null], ['Exfiltration', null, null], ['Impact', null, null],
];

function Coverage() {
  return (
    <section id="coverage">
      <h2>What this demo covers on the ATT&amp;CK map</h2>
      <p className="lead">Two techniques, shown end to end. This is the scope of the demo, not a statement about detection coverage in general.</p>
      <div className="tactics" role="list">
        {TACTICS.map(([name, tech, target]) => (
          tech ? (
            <button key={name} role="listitem" className="tactic on" onClick={() => document.getElementById(target!)?.scrollIntoView({ behavior: 'smooth' })}>
              <span>{name}</span><b>{tech}</b>
            </button>
          ) : (
            <div key={name} role="listitem" className="tactic"><span>{name}</span><b>not in demo</b></div>
          )
        ))}
      </div>
      <p className="note">T1110 Brute force (scenario 1) and T1609 Container administration command (scenario 2). Each rule you add later lights up another cell.</p>
    </section>
  );
}

function Replay() {
  const [n, setN] = useState(16);
  const [run, setRun] = useState(false);
  useEffect(() => {
    if (!run) return;
    setN(0);
    let i = 0;
    const t = setInterval(() => { i += 1; setN(i); if (i >= 16) { clearInterval(t); setRun(false); } }, 250);
    return () => clearInterval(t);
  }, [run]);
  const fails = Math.min(n, 15), success = n >= 16;
  const bw = 40, H = 150, unit = 9;
  return (
    <section id="replay">
      <h2>Brute force, replayed <Tag kind="synthetic" /></h2>
      <p className="lead">The attack script sends 15 failed logins from 203.0.113.45 and then one success. Rule A fires when the count passes 9; rule B fires when a success follows.</p>
      <svg viewBox="0 0 900 190" className="diagram" role="img" aria-label={`Replay of the synthetic attack: ${fails} failed logins${success ? ' then a success' : ''}`}>
        <line x1="40" y1={H - 10 * unit} x2="880" y2={H - 10 * unit} stroke="var(--grafana-page-warning)" strokeDasharray="5 4" />
        <text x="44" y={H - 10 * unit - 6} fontSize="11" fill="var(--grafana-page-warning)">alert threshold: more than 9 in 5 minutes</text>
        {Array.from({ length: 15 }, (_, i) => {
          const h = (i + 1) * unit * (i < fails ? 1 : 0);
          const over = i + 1 > 9;
          return <rect key={i} x={50 + i * 46} y={H - h} width={bw} height={h} rx="3" fill={over ? 'var(--grafana-page-error)' : 'var(--grafana-page-text-secondary)'} opacity={i < fails ? 1 : 0} />;
        })}
        <line x1="40" y1={H} x2="880" y2={H} stroke="var(--grafana-page-border-strong)" />
        <text x="50" y={H + 18} fontSize="11" fill="var(--grafana-page-text-secondary)">cumulative failed logins, one every 2 seconds</text>
        {success && <g><circle cx="800" cy="60" r="16" fill="var(--grafana-page-error)" /><text x="800" y="65" textAnchor="middle" fontSize="14" fill="var(--grafana-page-primary-text)">✓</text>
          <text x="800" y="95" textAnchor="middle" fontSize="12" fill="var(--grafana-page-text)">login succeeds</text><text x="800" y="111" textAnchor="middle" fontSize="12" fill="var(--grafana-page-error)">rule B: critical</text></g>}
        {fails > 9 && <text x={50 + 9 * 46} y="16" fontSize="12" fill="var(--grafana-page-error)">rule A: medium</text>}
      </svg>
      <button className="copy static" onClick={() => setRun(true)} disabled={run}>{run ? 'Replaying…' : 'Replay'}</button>
      <p className="note">Illustrative animation of the script's pattern, not a recording and not a live query. The live panel in the presenter view reads real data once the script has run.</p>
    </section>
  );
}

function ClientHero() {
  return (
    <section id="steps3">
      <h2>Three detections, one pipeline</h2>
      <ol className="three">
        <li><b>Mallory guesses her way in</b><span>She tries 15 passwords from 203.0.113.45. One failure is noise; fifteen is a pattern, and the success after it is the one to page for.</span></li>
        <li><b>She opens a shell in a pod</b><span>Application logs cannot show it. The Kubernetes audit log can, within seconds.</span></li>
        <li><b>On-call starts with answers</b><span>The page reaches the engineer, and the first investigation questions are already answered.</span></li>
      </ol>
    </section>
  );
}

function Limits() {
  return (
    <section id="limits">
      <h2>What this is not</h2>
      <table>
        <tbody>{OBJECTIONS.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

/* ---------- client view: Kubernetes story ---------- */

type Step = { title: string; text: string; nodes: string[]; edges: string[] };

const STORY: Step[] = [
  { title: 'A quiet cluster', text: 'Three workloads run in their own namespaces behind one ingress: the customer web tier, data ingest, and reporting. Names are illustrative. Logs and audit events flow to Loki all day; nobody is looking.', nodes: [], edges: [] },
  { title: '15 failed logins from one address', text: 'A single IP hammers the web login. One failure is noise; the rule counts failures per source IP over five minutes and, above nine, raises a medium alert.', nodes: ['attacker', 'ingress', 'web'], edges: ['e1', 'e2'] },
  { title: 'Then a success from the same address', text: 'The next login works. A second rule joins the burst with the success, so this one is critical: possible account compromise, and the one worth paging for.', nodes: ['attacker', 'ingress', 'web', 'alerts'], edges: ['e1', 'e2', 'e7'] },
  { title: 'Someone opens a shell in a pod', text: 'With access gained, the next move is kubectl exec into a reporting pod. The application sees nothing unusual; the Kubernetes API server records who, what and where.', nodes: ['kubectl', 'api', 'reports'], edges: ['e3', 'e4'] },
  { title: 'The audit event travels to Loki', text: 'Alloy tails the audit log and ships it. Only pods/exec and secrets are logged, so the volume stays small. One query language now covers both the logins and the audit event.', nodes: ['api', 'alloy', 'loki'], edges: ['e5', 'e6'] },
  { title: 'The alert reaches a person with answers', text: 'Alert rules fire, IRM pages the on-call engineer and escalates if nobody acknowledges, and Grafana Assistant answers the first questions: which IP, which usernames, what happened next.', nodes: ['loki', 'alerts', 'irm', 'assistant'], edges: ['e7', 'e8', 'e9'] },
];

function ClusterStory() {
  const [raw, setRaw] = useUrlState('step', '0', { description: 'Step of the cluster incident story, 0 to 5.', values: ['0', '1', '2', '3', '4', '5'] });
  const i = Math.max(0, Math.min(5, Number(raw) || 0));
  const s = STORY[i];
  const [play, setPlay] = useState(false);
  useEffect(() => {
    if (!play) return;
    const t = setTimeout(() => { if (i >= 5) setPlay(false); else setRaw(String(i + 1)); }, 3500);
    return () => clearTimeout(t);
  }, [play, i, setRaw]);
  const hot = (id: string) => s.nodes.includes(id);
  const edge = (id: string, x1: number, y1: number, x2: number, y2: number) => (
    <line key={id} x1={x1} y1={y1} x2={x2} y2={y2} className={s.edges.includes(id) ? 'edge on' : 'edge'} markerEnd={s.edges.includes(id) ? 'url(#ah)' : undefined} />
  );
  const node = (id: string, x: number, y: number, w: number, h: number, t: string, sub: string) => (
    <g key={id} className={hot(id) ? 'nd on' : 'nd'}>
      <rect x={x} y={y} width={w} height={h} rx="8" />
      <text x={x + w / 2} y={y + h / 2 - 2} textAnchor="middle" className="t1">{t}</text>
      <text x={x + w / 2} y={y + h / 2 + 14} textAnchor="middle" className="t2">{sub}</text>
    </g>
  );
  const ns = (id: string, x: number, y: number, name: string, execd?: boolean) => (
    <g key={id} className={hot(id) ? 'nd on' : 'nd'}>
      <rect x={x} y={y} width="150" height="84" rx="8" strokeDasharray="4 3" />
      <text x={x + 10} y={y + 18} className="t2">namespace/{name}</text>
      {[0, 1, 2].map((p) => (
        <circle key={p} cx={x + 32 + p * 42} cy={y + 52} r="13" className={execd && p === 0 && hot(id) ? 'pod bad' : 'pod'} />
      ))}
    </g>
  );
  return (
    <section id="story">
      <h2>One incident, followed through the cluster <Tag kind="synthetic" /></h2>
      <p className="lead">A replay of the demo on an illustrative cluster. Step through it, or let it play. Workload names are generic, not a description of your environment.</p>
      <svg viewBox="0 0 900 380" className="diagram" role="img" aria-label={`Cluster diagram, step ${i + 1} of 6: ${s.title}`}>
        <defs><marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--grafana-page-primary)" /></marker></defs>
        <rect x="170" y="10" width="440" height="360" rx="14" className="cluster" />
        <text x="184" y="30" className="t2">Kubernetes cluster (illustrative)</text>
        <rect x="660" y="10" width="230" height="360" rx="14" className="cluster" />
        <text x="674" y="30" className="t2">Grafana Cloud</text>
        {edge('e1', 140, 150, 190, 150)}{edge('e2', 250, 150, 300, 110)}
        {edge('e3', 140, 300, 490, 70)}{edge('e4', 520, 110, 450, 270)}
        {edge('e5', 560, 120, 560, 215)}{edge('e6', 610, 240, 690, 90)}
        {edge('e7', 775, 108, 775, 138)}{edge('e8', 775, 190, 775, 218)}{edge('e9', 775, 268, 775, 298)}
        {node('attacker', 10, 120, 130, 60, '203.0.113.45', 'attacker (synthetic)')}
        {node('kubectl', 10, 270, 130, 60, 'kubectl exec', 'with gained access')}
        {node('ingress', 190, 120, 70, 60, 'Ingress', '')}
        {ns('web', 300, 50, 'web')}
        {ns('ingest', 300, 150, 'ingest')}
        {ns('reports', 300, 250, 'reports', true)}
        {node('api', 460, 40, 130, 70, 'API server', 'audit log')}
        {node('alloy', 460, 220, 130, 50, 'Alloy', 'tail + trim')}
        {node('loki', 700, 50, 150, 56, 'Loki', 'logins + audit')}
        {node('alerts', 700, 140, 150, 50, 'Alert rules', 'A medium · B critical')}
        {node('irm', 700, 220, 150, 50, 'IRM', 'page + escalate')}
        {node('assistant', 700, 300, 150, 50, 'Assistant', 'first answers')}
      </svg>
      <div className="story-ctl">
        <button className="copy static" onClick={() => { setPlay(false); setRaw(String(Math.max(0, i - 1))); }} disabled={i === 0}>Previous</button>
        <span className="muted">Step {i + 1} of 6</span>
        <button className="copy static" aria-label="Next step" onClick={() => { setPlay(false); setRaw(String(Math.min(5, i + 1))); }} disabled={i === 5}>Next</button>
        <button className="copy static" onClick={() => { if (i >= 5) setRaw('0'); setPlay((p) => !p); }}>{play ? 'Pause' : 'Play'}</button>
      </div>
      <p className="detail" aria-live="polite"><b>{s.title}</b><br />{s.text}</p>
    </section>
  );
}

const AUDIT_LINES: { text: string; why: string }[] = [
  { text: '"verb": "create",', why: 'The action. Exec is recorded as create on the exec subresource; newer kubectl may show get instead, so the rule matches both.' },
  { text: '"user": { "username": "demo-dev@example.com" },', why: 'Who. Becomes the label user_username, so the alert can say who opened the shell.' },
  { text: '"objectRef": { "resource": "pods", "subresource": "exec",', why: 'What. Pods plus the exec subresource is the whole detection.' },
  { text: '             "namespace": "reports", "name": "reports-api-0" },', why: 'Where. Namespace and pod name go straight into the alert summary and can route to the owning team.' },
  { text: '"sourceIPs": ["203.0.113.77"]', why: 'From where. Application logs never carry this; the audit log does.' },
];

function AuditAnatomy() {
  const [k, setK] = useState(1);
  return (
    <section id="anatomy">
      <h2>Anatomy of the audit event <Tag kind="synthetic" /></h2>
      <p className="lead">The line the exec rule reads, trimmed to the fields that matter. Select a line.</p>
      <div className="anat">
        <pre role="list">{AUDIT_LINES.map((l, idx) => (
          <button key={idx} role="listitem" className={idx === k ? 'on' : ''} onClick={() => setK(idx)}>{l.text}</button>
        ))}</pre>
        <p className="detail" aria-live="polite">{AUDIT_LINES[k].why}</p>
      </div>
    </section>
  );
}

const NEXT_RULES: [string, string][] = [
  ['A person reads a Secret', 'Secrets are logged by the same audit policy; a human get on a secret is rare and worth a look.'],
  ['A privileged pod is created', 'Same audit stream, a different verb and object.'],
  ['A ClusterRoleBinding changes', 'Who gave whom cluster-wide rights, and when.'],
  ['Exec by someone not on the allow-list', 'The demo rule, with the usual on-call and CI accounts excluded.'],
  ['The audit stream goes quiet', 'The pipeline-silence rule from the guardrails: every detection depends on it.'],
];

function NextRules() {
  return (
    <section id="next">
      <h2>What the same pipeline can watch next</h2>
      <p className="lead">Candidates that reuse the audit stream already collected. They are not part of the demo and are not tested here.</p>
      <ul className="next">{NEXT_RULES.map(([a, b]) => <li key={a}><b>{a}</b><span>{b}</span></li>)}</ul>
    </section>
  );
}

/* ---------- solutions-engineer layer ---------- */

const PROOF: [string, string][] = [
  ['Three detections on your real audit and login logs', 'Same rules as the demo, pointed at a non-production cluster first.'],
  ['A false-positive review', 'After two weeks we read every alert together and decide what to allow-list or retire.'],
  ['Log volume measured before and after the allow-list policy', 'Numbers from your cluster, not ours, so the cost conversation uses facts.'],
  ['On-call routing tested end to end', 'A critical alert pages the right person, escalates, and a medium alert reaches chat.'],
  ['Rules kept in Git', 'Changes go through pull requests and deploy from CI, so someone other than the author reviews them.'],
];

function Prove() {
  return (
    <section id="prove">
      <h2>What we would prove together</h2>
      <p className="lead">A short proof of value on your own cluster. We agree the success targets with you at the start rather than promising them here.</p>
      <ol className="proof">{PROOF.map(([a, b]) => <li key={a}><b>{a}</b><span>{b}</span></li>)}</ol>
    </section>
  );
}

function Measured() {
  return (
    <section id="measured">
      <h2>Why the audit policy matters: a measurement <Tag kind="verified" /></h2>
      <p className="lead">On our own sandbox EKS cluster, with every control-plane log type switched on, the Kubernetes audit stream was 97% of roughly 2.4 GB of control-plane logs per day. The authenticator log, which says who connected, was about 10 MB.</p>
      <p className="note">Measured on our sandbox, not on your cluster. It shows why the demo logs only <code>pods/exec</code> and <code>secrets</code> instead of everything: the volume is in the audit stream, and the allow-list is what keeps it affordable. We have not measured the reduction yet; that is one of the proof points above.</p>
    </section>
  );
}

const DISCOVERY: [string, string[]][] = [
  ['Environment', ['Managed Kubernetes (EKS, AKS, GKE) or self-managed? Which regions and how many clusters?', 'Is control-plane audit logging on today, and where does it go?', 'What do you already use for detection or posture scanning? We complement it, we do not replace it.']],
  ['People and process', ['Who is on call for a security alert, and who for an application alert?', 'Which scenario worries you most: credential attacks, access to the cluster, or access to secrets?', 'Do rules need review by a second person before they go live?']],
  ['Compliance and budget', ['Is there an audit (for example SOC 2) that needs alert evidence kept for a period?', 'What is the current log volume and budget, and who owns it?', 'Do you want an agent to act on an alert, or only to help investigate?']],
];

function Discovery() {
  return (
    <section id="discovery">
      <h2>Discovery questions</h2>
      <p className="lead">Ask these before the demo, or in the first ten minutes. The answers decide which scenario gets the time and which become one slide.</p>
      {DISCOVERY.map(([g, qs]) => (
        <div key={g}><h3>{g}</h3><ul className="qs">{qs.map((q) => <li key={q}>{q}</li>)}</ul></div>
      ))}
    </section>
  );
}

const PREP: [string, string][] = [
  ['The day before', 'Run the whole demo once from a clean shell. Run the three Assistant prompts twice and save a screenshot of a good answer. Check which IRM channels the plan includes.'],
  ['30 minutes before', 'Start warm_baseline.py so the panels are live. Open Explore, the alert list, IRM and the Security investigation dashboard in separate tabs.'],
  ['5 minutes before', 'Every demo rule shows Normal. Notifications are on your phone. The token is in environment variables only, and no terminal shows it.'],
  ['If something fails', 'Cluster not cooperating: push the fake exec event. Assistant off: run the same LogQL in Explore and say the Assistant writes it. No network: show the replay in the client view.'],
  ['Afterwards', 'Stop the baseline, revoke the logs:write token, clear the demo alert states, and send the rule files and the proof-of-value plan.'],
];

function Prep() {
  return (
    <section id="prep">
      <h2>Demo day timeline</h2>
      <table>
        <tbody>{PREP.map(([a, b]) => <tr key={a}><td><b>{a}</b></td><td>{b}</td></tr>)}</tbody>
      </table>
      <p className="note">The scripts for this are in <code>demo/threat-detection</code> in the repository. They have not yet been run end to end against a live stack.</p>
    </section>
  );
}

function AttackTimeline() {
  // Seconds from the first failed login. Failures are 2 s apart, so the 10th is at 18 s and the success at about 30 s.
  // Rules evaluate every minute with no pending period, so an alert fires within one evaluation (up to 60 s) of its condition.
  const x = (s: number) => 90 + (s / 100) * 780;
  const marks: [number, string, string, boolean][] = [
    [0, 'First failed login', '203.0.113.45', false],
    [18, 'Threshold crossed', '10th failure in 5 min', true],
    [30, 'Login succeeds', 'same IP', false],
  ];
  return (
    <section id="timeline">
      <h2>Scenario 1 on a timeline <Tag kind="synthetic" /></h2>
      <p className="lead">Mallory, working from 203.0.113.45, fails 15 times in 30 seconds and then gets in. The detections follow within one evaluation cycle.</p>
      <svg viewBox="0 0 900 230" className="diagram" role="img" aria-label="Timeline: first failure at 0 seconds, threshold crossed at 18 seconds, success at 30 seconds, alerts fire within one minute of each condition, then the page">
        <line x1={x(0)} y1="110" x2={x(100)} y2="110" stroke="var(--grafana-page-border-strong)" strokeWidth="2" />
        {[0, 20, 40, 60, 80, 100].map((s) => (
          <g key={s}><line x1={x(s)} y1="105" x2={x(s)} y2="115" stroke="var(--grafana-page-border-strong)" /><text x={x(s)} y="132" textAnchor="middle" className="t2">{s} s</text></g>
        ))}
        {marks.map(([s, t, sub, hot], i) => (
          <g key={t}>
            <circle cx={x(s)} cy="110" r="7" fill={hot ? 'var(--grafana-page-error)' : 'var(--grafana-page-primary)'} />
            <text x={x(s)} y={i % 2 ? 70 : 52} textAnchor="middle" className="t1">{t}</text>
            <text x={x(s)} y={i % 2 ? 86 : 68} textAnchor="middle" className="t2">{sub}</text>
          </g>
        ))}
        <rect x={x(18)} y="150" width={x(78) - x(18)} height="14" rx="4" fill="var(--grafana-page-warning)" opacity="0.45" />
        <text x={x(18)} y="182" className="t2">Rule A (medium): fires at the next evaluation, within about a minute</text>
        <rect x={x(30)} y="192" width={x(90) - x(30)} height="14" rx="4" fill="var(--grafana-page-error)" opacity="0.45" />
        <text x={x(30)} y="224" className="t2">Rule B (critical): the success joins the burst, then IRM pages on-call</text>
      </svg>
      <p className="note">Timings follow the demo script (one failure every 2 seconds, rules evaluated every minute, pending period 0). They describe the demo configuration, not a guaranteed detection time.</p>
    </section>
  );
}

const DASH_URL = 'https://hanenmizouniorg.grafana.net/d/llm-eval-security-investigation';

const DASH_PANELS: [string, string][] = [
  ['Failed logins per source IP', 'The count the brute-force rule watches, with its threshold drawn as a line. Alert annotations mark when the rule goes Pending and Alerting.'],
  ['Top source IPs', 'Mallory at 203.0.113.45 rises to the top of the table within seconds.'],
  ['Live log for the attacker', 'Every line from one IP, filtered by a variable you can change on stage.'],
  ['Alert rules right now', 'The rules and their current state, next to the evidence.'],
  ['Rule state history', 'The Pending to Alerting transitions as a log, so the timing is visible.'],
  ['Exec into a pod', 'The Kubernetes audit events behind scenario 2.'],
];

function DashboardSection() {
  return (
    <section id="dashboard">
      <h2>The investigation dashboard</h2>
      <p className="lead">Most of the demo happens on one dashboard. It is a real Grafana dashboard kept in Terraform, not a picture of one, so it opens in Grafana and needs access to this stack.</p>
      <p><a href={DASH_URL} target="_blank" rel="noreferrer">Open Security investigation in Grafana</a></p>
      <ol className="proof">{DASH_PANELS.map(([a, b]) => <li key={a}><b>{a}</b><span>{b}</span></li>)}</ol>
      <p className="note">The panels fill once the synthetic scripts have run. Annotations lining up with a firing rule have not been verified on this stack yet.</p>
    </section>
  );
}

const TOC_CLIENT: [string, string][] = [['steps3', 'Three detections'], ['story', 'Incident in the cluster'], ['dashboard', 'Dashboard'], ['anatomy', 'Audit event'], ['coverage', 'ATT&CK scope'], ['timeline', 'Timeline'], ['guardrails', 'Cost guardrails'], ['measured', 'Measured volume'], ['prove', 'Proof of value'], ['limits', 'What this is not']];
const TOC_PRESENTER: [string, string][] = [['frame', 'Run of show'], ['map', 'Signal path'], ['replay', 'Replay'], ['next', 'Next rules'], ['setup', 'Setup'], ['s1-brute', '1 · Brute force'], ['s2-exec', '2 · Exec into a pod'], ['s3-respond', '3 · Respond'], ['guardrails', 'Cost guardrails'], ['talk', 'Talk track'], ['discovery', 'Discovery'], ['prep', 'Demo day'], ['open', 'Open questions']];

export function App() {
  const [view, setView] = useTab('view', ['client', 'presenter'] as const, 'Client view for the audience, or presenter view with setup, scripts and talk track.');
  const toc = view === 'client' ? TOC_CLIENT : TOC_PRESENTER;
  return (
    <div className="shell">
      <style>{CSS}</style>
      <nav className="toc" aria-label="Sections">
        <div className="switch" role="tablist" aria-label="View">
          {(['client', 'presenter'] as const).map((v) => <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === 'client' ? 'Client' : 'Presenter'}</button>)}
        </div>
        {toc.map(([id, l]) => <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }); }}>{l}</a>)}
      </nav>
      <main>
        <header>
          <h1>From a kubectl exec to an answer: threat detection for Kubernetes with Grafana</h1>
          <p className="lead">Logs land in Loki, a Sigma-style rule becomes a Grafana alert, and the alert reaches on-call and an AI investigation. The demo runs on synthetic data, so it can be repeated as often as needed. Prepared for Iconosquare; workload names are generic until we confirm your cluster layout.</p>
          {view === 'presenter' && <Pipeline />}
        </header>
        {view === 'client' ? (
          <>
            <ClientHero />
            <ClusterStory />
            <DashboardSection />
            <AuditAnatomy />
            <Coverage />
            <AttackTimeline />
            <Guardrails />
            <Measured />
            <Prove />
            <Limits />
          </>
        ) : (
          <>
            <Frame />
            <StoryMap />
            <Replay />
            <NextRules />
            <Setup />
            <Scenario1 />
            <Scenario2 />
            <Scenario3 />
            <Guardrails />
            <TalkTrack />
            <Discovery />
            <Prep />
            <Questions />
          </>
        )}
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
section,header{margin-bottom:44px}
h1{font-size:28px;margin:0 0 8px}
h2{font-size:19px;margin:0 0 8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
h3{font-size:15px;margin:20px 0 8px;display:flex;gap:8px;align-items:center}
.lead{color:var(--grafana-page-text-secondary);max-width:72ch;margin:0 0 14px}
.note{font-size:13px;color:var(--grafana-page-text-secondary);margin:8px 0}
.muted{color:var(--grafana-page-text-disabled)}.bad{color:var(--grafana-page-error)}
code{font-family:var(--grafana-page-font-monospace);font-size:12px}
.tag{font-size:11px;font-weight:500;padding:1px 8px;border-radius:10px;border:1px solid var(--grafana-page-border-strong);color:var(--grafana-page-text-secondary)}
.tag.live{color:var(--grafana-page-success);border-color:var(--grafana-page-success)}
.tag.unverified{color:var(--grafana-page-warning);border-color:var(--grafana-page-warning)}
.diagram{width:100%;height:auto;margin-top:8px}
.facts{display:flex;gap:32px;margin:8px 0 12px;flex-wrap:wrap}
.facts div{display:flex;flex-direction:column}
.facts b{font-size:24px;font-weight:600}.facts span{font-size:12px;color:var(--grafana-page-text-secondary)}
.panel{border:1px solid var(--grafana-page-border);border-radius:var(--grafana-page-radius);overflow:hidden;margin:8px 0}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--grafana-page-border);flex-wrap:wrap}
.tabs button{background:none;border:0;border-bottom:2px solid transparent;color:var(--grafana-page-text-secondary);padding:8px 12px;cursor:pointer;font:inherit;font-size:13px}
.tabs button.on{color:var(--grafana-page-text);border-bottom-color:var(--grafana-page-primary)}
.code{position:relative;background:var(--grafana-page-surface-secondary);border-radius:var(--grafana-page-radius);margin:8px 0}
.code pre{margin:0;padding:16px;overflow:auto;font-family:var(--grafana-page-font-monospace);font-size:12.5px;line-height:1.5}
.copy{position:absolute;top:8px;right:8px;font:inherit;font-size:12px;padding:3px 10px;border-radius:4px;border:1px solid var(--grafana-page-border-strong);background:var(--grafana-page-surface);color:var(--grafana-page-text);cursor:pointer}
.steps{padding-left:20px;display:flex;flex-direction:column;gap:6px;font-size:14px;margin:8px 0}
.callout{padding:12px 16px;background:var(--grafana-page-surface-secondary);border-radius:var(--grafana-page-radius);margin:12px 0;font-size:14px}
table{width:100%;border-collapse:collapse;font-size:14px;margin:8px 0}
th,td{text-align:left;padding:8px;border-bottom:1px solid var(--grafana-page-border);vertical-align:top}
th{font-weight:500;color:var(--grafana-page-text-secondary)}
.check{list-style:none;padding:0;display:flex;flex-direction:column;gap:8px;font-size:14px}
.switch{display:flex;gap:4px;margin-bottom:12px}
.switch button{flex:1;font:inherit;font-size:12px;padding:4px;border:1px solid var(--grafana-page-border-strong);background:none;color:var(--grafana-page-text-secondary);border-radius:4px;cursor:pointer}
.switch button.on{background:var(--grafana-page-primary);color:var(--grafana-page-primary-text);border-color:var(--grafana-page-primary)}
.detail{margin:8px 0;max-width:72ch;font-size:15px;min-height:4.5em}
.tactics{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:6px}
.tactic{font:inherit;text-align:left;display:flex;flex-direction:column;gap:2px;padding:8px 10px;border:1px dashed var(--grafana-page-border);border-radius:var(--grafana-page-radius);background:none;color:var(--grafana-page-text-disabled);font-size:12px}
.tactic b{font-size:11px;font-weight:500}
.tactic.on{border:1px solid var(--grafana-page-primary);background:var(--grafana-page-surface-secondary);color:var(--grafana-page-text);cursor:pointer}
.tactic.on b{font-size:14px;color:var(--grafana-page-link)}
.copy.static{position:static;margin-top:6px}
.three{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:24px;counter-reset:n}
.three li{counter-increment:n}
.three li::before{content:counter(n);display:block;font-size:34px;font-weight:600;color:var(--grafana-page-link);line-height:1}
.three b{display:block;margin:6px 0 4px}.three span{font-size:14px;color:var(--grafana-page-text-secondary)}
.diagram .cluster{fill:none;stroke:var(--grafana-page-border-strong);stroke-width:1.5}
.diagram .nd rect{fill:var(--grafana-page-surface);stroke:var(--grafana-page-border-strong);transition:all .3s}
.diagram .nd.on rect{stroke:var(--grafana-page-primary);stroke-width:2.5;fill:var(--grafana-page-surface-secondary)}
.diagram .t1{font-size:13px;font-weight:600;fill:var(--grafana-page-text)}
.diagram .t2{font-size:11px;fill:var(--grafana-page-text-secondary)}
.diagram .pod{fill:var(--grafana-page-border-strong);transition:fill .3s}
.diagram .nd.on .pod{fill:var(--grafana-page-primary)}
.diagram .nd.on .pod.bad{fill:var(--grafana-page-error)}
.diagram .edge{stroke:var(--grafana-page-border);stroke-width:1.5;stroke-dasharray:4 4}
.diagram .edge.on{stroke:var(--grafana-page-primary);stroke-width:2.5;stroke-dasharray:none}
.story-ctl{display:flex;gap:12px;align-items:center;margin:8px 0}
.story-ctl .copy{margin:0}
.anat{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:24px;align-items:start}
.anat pre{display:flex;flex-direction:column;margin:0;background:var(--grafana-page-surface-secondary);border-radius:var(--grafana-page-radius);padding:12px;font-family:var(--grafana-page-font-monospace);font-size:12.5px;overflow:auto}
.anat pre button{text-align:left;font:inherit;white-space:pre;background:none;border:0;border-left:3px solid transparent;color:var(--grafana-page-text-secondary);padding:4px 8px;cursor:pointer}
.anat pre button.on{border-left-color:var(--grafana-page-primary);color:var(--grafana-page-text);background:var(--grafana-page-surface)}
.next{list-style:none;padding:0;display:flex;flex-direction:column;gap:10px}
.next li{display:grid;grid-template-columns:260px 1fr;gap:16px;font-size:14px}
.next span{color:var(--grafana-page-text-secondary)}
@media(max-width:760px){.anat,.next li{grid-template-columns:1fr}}
.tag.verified{color:var(--grafana-page-success);border-color:var(--grafana-page-success)}
.proof{padding-left:20px;display:flex;flex-direction:column;gap:10px}
.proof span{display:block;font-size:14px;color:var(--grafana-page-text-secondary)}
.qs{display:flex;flex-direction:column;gap:6px;font-size:14px;padding-left:20px;margin:0 0 8px}
@media(max-width:760px){.shell{grid-template-columns:1fr}.toc{position:static;flex-direction:row;flex-wrap:wrap}}
`;
