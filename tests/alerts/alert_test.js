// Fault-injection test for ONE alert: baseline (false-positive check) -> inject (must fire) ->
// recover (must resolve). Data-driven by tests/alerts/scenarios/<SCENARIO>.json.
//
//   k6 run -e SCENARIO=handoff-spike -e BOT_URL=http://localhost:8080 \
//          -e GRAFANA_URL=https://<stack>.grafana.net tests/alerts/alert_test.js
//
// GRAFANA_TOKEN (a read-only/Viewer service-account token) comes from YOUR shell environment; the
// script never prints it. Run against staging or the POC stack, never a production bot: it sends
// synthetic traffic that skews outcome ratios.
import http from 'k6/http';
import { sleep, fail } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const SC = JSON.parse(open(`./scenarios/${__ENV.SCENARIO}.json`));
const BOT = __ENV.BOT_URL || 'http://localhost:8080';
const GRAFANA = (__ENV.GRAFANA_URL || '').replace(/\/$/, '');
const TOKEN = __ENV.GRAFANA_TOKEN || '';

const falsePositives = new Counter('alert_false_positives');
const fired = new Rate('alert_fired');
const resolved = new Rate('alert_resolved');
const timeToFire = new Trend('alert_time_to_fire_s');
const timeToResolve = new Trend('alert_time_to_resolve_s');

export const options = {
  scenarios: { alert: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3h' } },
  thresholds: {
    alert_false_positives: ['count==0'],
    alert_fired: ['rate==1'],
    alert_resolved: ['rate==1'],
    alert_time_to_fire_s: [`max<${SC.detect_sla_s}`],
    alert_time_to_resolve_s: [`max<${SC.recover_sla_s}`],
  },
};

function alertState() {
  const r = http.get(`${GRAFANA}/api/prometheus/grafana/api/v1/rules`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    tags: { name: 'grafana_rules' },
  });
  if (r.status !== 200) fail(`Grafana rules API returned ${r.status} (check GRAFANA_URL / GRAFANA_TOKEN scope)`);
  for (const g of r.json('data.groups')) {
    for (const rule of g.rules) {
      if (rule.uid === SC.alert_uid || rule.name === SC.alert_title) return rule.state; // inactive|pending|firing
    }
  }
  fail(`alert ${SC.alert_uid} (${SC.alert_title}) not found: is the Terraform applied?`);
}

function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

// Send `rps` requests in one second, drawn from `questions`.
function tick(questions, rps) {
  const reqs = [];
  for (let i = 0; i < rps; i++) {
    reqs.push(['POST', `${BOT}/ask`, JSON.stringify({ question: pick(questions) }),
      { headers: { 'Content-Type': 'application/json' }, tags: { name: 'ask' } }]);
  }
  http.batch(reqs);
  sleep(1);
}

// Run `questions` at `rps` for up to `maxS`, polling the alert every pollS. `until(state)` ends early.
function phase(questions, rps, maxS, pollS, until) {
  const t0 = Date.now();
  let state = alertState();
  let sincePoll = 0;
  while ((Date.now() - t0) / 1000 < maxS) {
    tick(questions, rps);
    sincePoll += 1;
    if (sincePoll >= pollS) {
      state = alertState();
      sincePoll = 0;
      if (until && until(state)) return { state, elapsed: (Date.now() - t0) / 1000 };
    }
  }
  return { state, elapsed: (Date.now() - t0) / 1000, timedOut: true };
}

export default function () {
  if (!GRAFANA || !TOKEN) fail('set GRAFANA_URL and GRAFANA_TOKEN in the environment');
  if (alertState() === 'firing') fail('alert is already firing before the test: environment is degraded, fix it first');

  // 1) Baseline: realistic healthy traffic must NOT fire (false-positive check).
  const base = phase(SC.healthy_questions, SC.baseline_rps, SC.baseline_seconds, 15, (s) => s === 'firing');
  if (base.state === 'firing') falsePositives.add(1);

  // 2) Inject the fault: the alert must fire within the detection SLA.
  const inj = phase(SC.fault_questions, SC.inject_rps, SC.detect_sla_s, 15, (s) => s === 'firing');
  const didFire = inj.state === 'firing';
  fired.add(didFire);
  if (didFire) timeToFire.add(inj.elapsed);

  // 3) Recover: healthy traffic dilutes the fault; the alert must resolve within the recovery SLA.
  const rec = phase(SC.healthy_questions, SC.recover_rps, SC.recover_sla_s, 15, (s) => s === 'inactive');
  const didResolve = rec.state === 'inactive';
  resolved.add(didResolve);
  if (didResolve) timeToResolve.add(rec.elapsed);
}

export function handleSummary(data) {
  const m = data.metrics;
  const v = (k, f) => (m[k] && m[k].values[f] !== undefined ? m[k].values[f] : 'n/a');
  const out = {
    scenario: __ENV.SCENARIO,
    alert: SC.alert_uid,
    false_positives: v('alert_false_positives', 'count'),
    fired: v('alert_fired', 'rate') === 1,
    time_to_fire_s: v('alert_time_to_fire_s', 'max'),
    resolved: v('alert_resolved', 'rate') === 1,
    time_to_resolve_s: v('alert_time_to_resolve_s', 'max'),
    detect_sla_s: SC.detect_sla_s,
    recover_sla_s: SC.recover_sla_s,
  };
  return { stdout: JSON.stringify(out, null, 2) + '\n', 'alert-test-result.json': JSON.stringify(out, null, 2) };
}
