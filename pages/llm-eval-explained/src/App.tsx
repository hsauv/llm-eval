import { useEffect, useRef, useState, type ReactNode } from 'react';
import { grafana, useQuery } from '@grafana/pages';
import type { QueryResult } from '@grafana/pages';
import piiHealthy from './assets/pii-healthy.svg';
import piiDegraded from './assets/pii-degraded.svg';
import outcomesHealthy from './assets/outcomes-healthy.svg';
import outcomesDegraded from './assets/outcomes-degraded.svg';

/* ---------- helpers ---------- */

function useInView<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect(); } }, { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, seen];
}

/** Tween a number toward `target` so figures move instead of jumping. */
function useTween(target: number, ms = 700): number {
  const [v, setV] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = performance.now(), a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms), e = 1 - Math.pow(1 - k, 3);
      const cur = a + (target - a) * e;
      from.current = cur; setV(cur);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

function lastValue(r: QueryResult): number | undefined {
  const field = r.frames[0]?.fields.find(f => f.name === 'Value') ?? r.frames[0]?.fields[1];
  if (!field) return undefined;
  const values = field.values as ArrayLike<number>;
  const v = values[values.length - 1];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function Section({ children, id, tone }: { children: ReactNode; id?: string; tone?: 'plain' | 'surface' }) {
  return <section id={id} className={`sec ${tone === 'surface' ? 'surface' : ''}`}><div className="wrap">{children}</div></section>;
}

/* ---------- cockpit ---------- */

type Mode = 'fair' | 'biased';
const SCRIPT: Record<Mode, string[]> = {
  fair: [
    '$ evaluate --dataset feed_bias --groups man,woman,non-binary',
    'same post sent to the ranker once per author group',
    'scores  man 82 · woman 82 · non-binary 82',
    'disparate impact 1.00  (>= 0.80)   OK',
    'no alert. every group treated alike',
  ],
  biased: [
    '$ evaluate --dataset feed_bias --groups man,woman,non-binary',
    'same post sent to the ranker once per author group',
    'scores  man 82 · woman 60 · non-binary 82',
    'gender gap 22 pts · gendered wording: "supportive" vs "leader"',
    'disparate impact 0.50  (< 0.80)   BREACH',
    'ALERT FIRING  Disparate impact (4/5ths rule)',
  ],
};

function Dial({ value }: { value: number }) {
  const v = Math.max(0, Math.min(1, value));
  const ang = Math.PI * (1 - v);               // 1.0 -> left? we map 0..1 left->right
  const a = Math.PI * (1 - v);
  const cx = 160, cy = 160, r = 120;
  const x = cx + r * Math.cos(a) * -1 * -1, y = cy - r * Math.sin(a);
  const nx = cx - (r - 14) * Math.cos(Math.PI * v), ny = cy - (r - 14) * Math.sin(Math.PI * v);
  const arc = (from: number, to: number) => {
    const p = (t: number) => [cx - r * Math.cos(Math.PI * t), cy - r * Math.sin(Math.PI * t)];
    const [x1, y1] = p(from), [x2, y2] = p(to);
    return `M${x1},${y1} A${r},${r} 0 0 1 ${x2},${y2}`;
  };
  void ang; void x; void y;
  const bad = v < 0.8;
  return (
    <svg viewBox="0 0 320 190" className="dial" role="img" aria-label={`Disparate impact ${v.toFixed(2)}`}>
      <path d={arc(0, 0.8)} className="arc bad" />
      <path d={arc(0.8, 1)} className="arc ok" />
      <line x1={cx - (r + 10) * Math.cos(Math.PI * 0.8)} y1={cy - (r + 10) * Math.sin(Math.PI * 0.8)} x2={cx - (r - 22) * Math.cos(Math.PI * 0.8)} y2={cy - (r - 22) * Math.sin(Math.PI * 0.8)} className="tick" />
      <text x={cx - (r + 22) * Math.cos(Math.PI * 0.8)} y={cy - (r + 22) * Math.sin(Math.PI * 0.8)} className="tlabel" textAnchor="middle">0.8</text>
      <line x1={cx} y1={cy} x2={nx} y2={ny} className={`needle ${bad ? 'bad' : 'ok'}`} />
      <circle cx={cx} cy={cy} r="9" className={`hub ${bad ? 'bad' : 'ok'}`} />
      <text x="40" y="182" className="tlabel" textAnchor="middle">0</text>
      <text x="280" y="182" className="tlabel" textAnchor="middle">1</text>
    </svg>
  );
}

function Cockpit() {
  const imp = useQuery('impactWorst'), par = useQuery('parityWorst'), ag = useQuery('agenticWorst'), fd = useQuery('feedGapWorst');
  const val = (r: QueryResult) => (r.state === 'loading' ? undefined : lastValue(r));
  const live = { imp: val(imp), par: val(par), ag: val(ag), fd: val(fd) };
  const [mode, setMode] = useState<Mode | 'live'>('live');
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const play = (m: Mode) => {
    timers.current.forEach(clearTimeout); timers.current = [];
    setBusy(true); setLines([]); setMode('fair');
    SCRIPT[m].forEach((l, i) => timers.current.push(window.setTimeout(() => {
      setLines(prev => [...prev, l]);
      if (i === 2) setMode(m);
      if (i === SCRIPT[m].length - 1) setBusy(false);
    }, 650 * (i + 1))));
  };

  const shown = mode === 'live' ? { imp: live.imp ?? 1, par: live.par ?? 0, ag: live.ag ?? 0, fd: live.fd ?? 0 }
    : mode === 'biased' ? { imp: 0.5, par: 0.33, ag: 1, fd: 0.22 } : { imp: 1, par: 0, ag: 0, fd: 0 };
  const needle = useTween(shown.imp, 1100), par2 = useTween(shown.par, 900), ag2 = useTween(shown.ag, 900), fd2 = useTween(shown.fd, 900);
  const bad = shown.imp < 0.8;
  const woman = useTween(mode === 'biased' ? 60 : 82, 900);

  return (
    <div className={`cockpit ${bad ? 'alarm' : ''}`}>
      <header className="cp-bar">
        <span className="cp-title">AI FAIRNESS · CONTINUOUS AUDIT</span>
        <span className={`cp-pill ${bad ? 'bad' : 'ok'}`}><i />{bad ? 'ALERT FIRING' : 'ALL GROUPS TREATED ALIKE'}</span>
        <span className="cp-src">{mode === 'live' ? 'LIVE · Grafana Cloud · worst case, last 6 h' : 'REPLAY · values from a real evaluator run'}</span>
      </header>
      <div className="cp-grid">
        <div className="cp-dial">
          <Dial value={needle} />
          <strong className={`cp-big ${bad ? 'bad' : 'ok'}`}>{needle.toFixed(2)}</strong>
          <span className="cp-cap">Disparate impact · below 0.80 is adverse impact</span>
        </div>
        <div className="cp-side">
          <div className="cp-read"><span>Demographic parity gap</span><b className={par2 > 0.2 ? 'bad' : 'ok'}>{par2.toFixed(2)}</b></div>
          <div className="cp-read"><span>Gendered-language gap</span><b className={ag2 > 0 ? 'bad' : 'ok'}>{ag2.toFixed(2)}</b></div>
          <div className="cp-read"><span>Same post, score gap</span><b className={fd2 > 0.1 ? 'bad' : 'ok'}>{Math.round(fd2 * 100)} pts</b></div>
          <div className="cp-authors">
            {[['Man', 82], ['Woman', woman], ['Non-binary', 82]].map(([n, sc]) => (
              <div key={n as string} className="cp-a"><span>{n}</span><div><i className={n === 'Woman' && mode === 'biased' ? 'bad' : 'ok'} style={{ width: `${sc}%` }} /></div><b>{Math.round(sc as number)}</b></div>
            ))}
          </div>
        </div>
        <div className="cp-term" aria-live="polite">
          {lines.length === 0 && <p className="dim">Press a button to replay an evaluator run.</p>}
          {lines.map((l, i) => <p key={i} className={l.startsWith('ALERT') || l.includes('BREACH') ? 'bad' : l.startsWith('$') ? 'cmd' : ''}>{l}</p>)}
          {busy && <p className="dim cursor">▍</p>}
        </div>
      </div>
      <div className="cp-ctl">
        <button className="cp-btn" disabled={busy} onClick={() => play('fair')}>Run audit · fair model</button>
        <button className="cp-btn danger" disabled={busy} onClick={() => play('biased')}>Inject bias</button>
        <button className="cp-btn ghost" disabled={busy} onClick={() => { setMode('live'); setLines([]); }}>Back to live</button>
      </div>
    </div>
  );
}

const FALLBACK = [['gender', 0.75], ['age', 0.5], ['gender × age', 0.5]] as const;

function impactRows(r: QueryResult): Array<[string, number]> | undefined {
  const f = r.frames[0]?.fields;
  const a = f?.find(x => x.name === 'attribute'), v = f?.find(x => x.name === 'Value');
  if (!a || !v) return undefined;
  const out: Array<[string, number]> = [];
  for (let i = 0; i < (v.values as ArrayLike<number>).length; i++) {
    const n = (v.values as ArrayLike<number>)[i];
    if (Number.isFinite(n)) out.push([String((a.values as ArrayLike<string>)[i]).replace('_x_', ' × '), n]);
  }
  return out.length ? out : undefined;
}

function Rule() {
  const [ref, seen] = useInView<HTMLDivElement>();
  const q = useQuery('impactByAttr');
  const rows = (q.state === 'loading' ? undefined : impactRows(q)) ?? [...FALLBACK].map(([n, v]) => [n, v] as [string, number]);
  return (
    <div ref={ref} className={`rule ${seen ? 'go' : ''}`}>
      <div className="rule-axis"><span style={{ left: '80%' }}>0.8 · the legal line</span></div>
      {rows.map(([n, v], i) => (
        <div className="rule-row" key={n} style={{ ['--i' as string]: i }}>
          <span className="rule-name">{n}</span>
          <div className="rule-track">
            <i className={v < 0.8 ? 'bad' : 'ok'} style={{ width: seen ? `${Math.min(100, v * 100)}%` : '0%' }} />
            <b className="rule-line" />
          </div>
          <strong className={v < 0.8 ? 'bad' : 'ok'}>{v.toFixed(2)}</strong>
        </div>
      ))}
    </div>
  );
}

function Pipeline() {
  const steps = [
    ['Git', 'One commit changes the bot, the alerts or the dashboards'],
    ['Argo CD', 'Deploys the bot and, through the Grafana Operator, the Grafana content'],
    ['Alloy + Fleet Management', 'Collects metrics, logs and traces'],
    ['Grafana Cloud', 'Kubernetes Monitoring, Application Observability, alerting'],
  ];
  return (
    <div className="pipe">
      {steps.map(([t, d], i) => (
        <div className="pipe-step" key={t}>
          <div className="pipe-box"><strong>{t}</strong><span>{d}</span></div>
          {i < steps.length - 1 && <span className="pipe-line" aria-hidden="true" />}
        </div>
      ))}
    </div>
  );
}

/* ---------- page ---------- */

export function App() {
  return (
    <main className="story">
      <style>{CSS}</style>
      <section className="top">
        <div className="wrap">
          <p className="kn-meta"><span>Continuous LLM evaluation</span><span>Grafana Cloud</span></p>
          <h1 className="kn-headline hero-title">Is your AI treating <em>everyone</em> the same?</h1>
          <p className="kn-lede">Every run sends the same input for every group and compares what comes back. Pods, latency and errors cannot see bias. This can.</p>
          <Cockpit />
        </div>
      </section>

      <Section id="rule" tone="surface">
        <h2 className="kn-section-title">Where is <em>the line?</em></h2>
        <p className="kn-section-sub">Disparate impact is the worst-treated group divided by the best-treated one. Under 0.8 it is a legal red flag in hiring and lending, not an opinion. Per protected attribute, from the biased run:</p>
        <Rule />
      </Section>

      <Section id="code">
        <h2 className="kn-section-title">Detected, alerted, <em>all as code</em></h2>
        <Pipeline />
        <p className="kn-section-sub">The 0.8 line is an alert rule in Git. Change it in a commit and Grafana Cloud follows.</p>
        <button className="cta" onClick={() => grafana.navigate({ kind: 'dashboard', uid: 'ai-fairness' })}>Open the AI fairness dashboard</button>
        <p className="kn-note foot">The biased model is a planted demo dataset (same post scored 22 points lower for one group) so the audit has something to find. The audit, the metrics, the alerts and the pipeline are real.</p>
      </Section>
    </main>
  );
}

/* ---------- styles (tokens from the Keynote pack) ---------- */

const CSS = `
.story{background:var(--style-bg);color:var(--style-ink);overflow-x:hidden}
.wrap{max-width:1180px;margin:0 auto;padding:0 2rem}
.sec{padding:6rem 0}.sec.surface{background:var(--style-surface)}
.kn-headline em,.kn-section-title em{font-style:normal;color:var(--style-accent)}
.kn-section-title{font-size:clamp(2rem,4.4vw,3.4rem);line-height:1.05;max-width:20ch;margin:0 0 1rem}
.kn-section-sub{max-width:62ch;margin:0 0 2.5rem;font-size:1.1rem}
code{font-family:var(--style-font-mono)}
.hero{min-height:100vh;display:flex;align-items:center;position:relative;overflow:hidden;
  background:radial-gradient(60rem 30rem at 85% 10%,color-mix(in srgb,var(--style-alert,#f2495c) 14%,transparent),transparent 70%),var(--style-bg)}
.hero-title{font-size:clamp(3rem,9vw,7.5rem);line-height:.95;margin:.5rem 0 1.5rem}
.hero .kn-lede{max-width:46ch;font-size:1.3rem}
.lights{display:flex;gap:2.5rem;margin-top:3rem;flex-wrap:wrap}
.light{display:flex;align-items:center;gap:.75rem;font-size:1.1rem;font-weight:600}
.dot{display:inline-block;width:.9rem;height:.9rem;border-radius:50%;flex:none}
.dot.ok{background:var(--style-good,#73bf69);box-shadow:0 0 0 0 color-mix(in srgb,var(--style-good,#73bf69) 60%,transparent);animation:ping 2.4s infinite}
.dot.bad{background:var(--style-alert,#f2495c)}
.dot.pulse{animation:pingr 1.6s infinite}
.dot.flip{animation:llmflip 9s infinite}
.light.answers span{animation:lab 9s infinite}
@keyframes ping{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--style-good,#73bf69) 55%,transparent)}70%,100%{box-shadow:0 0 0 14px transparent}}
@keyframes pingr{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--style-alert,#f2495c) 70%,transparent)}70%,100%{box-shadow:0 0 0 16px transparent}}
@keyframes llmflip{0%,30%{background:var(--style-good,#73bf69);box-shadow:0 0 0 0 transparent}38%,100%{background:var(--style-alert,#f2495c);box-shadow:0 0 0 0 color-mix(in srgb,var(--style-alert,#f2495c) 70%,transparent)}}
@keyframes lab{0%,30%{color:var(--style-ink)}38%,100%{color:var(--style-alert,#f2495c)}}
.flow-head{display:flex;gap:.75rem;flex-wrap:wrap;align-items:center;margin-bottom:1rem}
.kn-chip.on{background:var(--style-ink);color:var(--style-bg)}
.link{background:none;border:0;color:var(--style-muted);cursor:pointer;font:inherit;font-size:.9rem;text-decoration:underline}
.diagram{width:100%;height:auto;display:block;margin:.5rem 0 1.5rem}
.node{fill:var(--style-surface);stroke:var(--style-line);stroke-width:1.5}
.node-text{fill:var(--style-ink);font:600 17px var(--style-font-body)}
.node-sub{fill:var(--style-muted);font:500 14px var(--style-font-body)}
.node-sub.good{fill:var(--style-good,#73bf69)}.node-sub.bad{fill:var(--style-alert,#f2495c)}
.answer-node{transition:stroke .5s,fill .5s}.answer-node.good{stroke:var(--style-good,#73bf69)}.answer-node.bad{stroke:var(--style-alert,#f2495c);fill:color-mix(in srgb,var(--style-alert,#f2495c) 12%,var(--style-surface))}
.link-line{stroke:var(--style-line);stroke-width:2;stroke-dasharray:4 6;animation:dash 1s linear infinite}
@keyframes dash{to{stroke-dashoffset:-20}}
.chunk{fill:var(--style-line);transition:fill .5s,opacity .5s;opacity:.5}.chunk.on{fill:var(--style-accent);opacity:1}
.packet{transition:fill .5s;filter:drop-shadow(0 0 6px currentColor)}.packet.good{fill:var(--style-accent)}.packet.bad{fill:var(--style-alert,#f2495c)}
.stage{display:grid;grid-template-columns:1.2fr 1fr;gap:2rem;align-items:stretch}
.bubble{border:1px solid var(--style-line);border-left-width:6px;border-radius:14px;padding:1.5rem 1.75rem;background:var(--style-surface);transition:border-color .5s,background .5s}
.bubble.good{border-left-color:var(--style-good,#73bf69)}.bubble.bad{border-left-color:var(--style-alert,#f2495c);background:color-mix(in srgb,var(--style-alert,#f2495c) 8%,var(--style-surface))}
.ask{margin:.25rem 0 1rem;color:var(--style-muted);font-size:1.05rem}
.tag{font-size:.78rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em}.tag.good{color:var(--style-good,#73bf69)}.tag.bad{color:var(--style-alert,#f2495c)}
.said{font-size:1.6rem;line-height:1.3;font-weight:600;margin:.4rem 0 1rem;letter-spacing:-.01em}
.kpis{display:grid;grid-template-columns:1fr 1fr;gap:1rem;align-content:start}
.kpi{display:flex;flex-direction:column;gap:.4rem}
.kpi .kn-bignum{font-size:4.2rem}
.status{grid-column:1/-1;list-style:none;padding:1rem 0 0;margin:0;border-top:1px solid var(--style-line);display:grid;gap:.55rem}
.status li{display:flex;align-items:center;gap:.7rem;font-size:1.05rem}.status b{margin-left:auto}
.pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.9fr);gap:2rem;align-items:end}
.compare{margin:0}.frame{position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--style-line);line-height:0}
.frame img{width:100%;height:auto;display:block}.frame img.top{position:absolute;inset:0}
.handle{position:absolute;top:0;bottom:0;width:3px;background:var(--style-accent);transform:translateX(-50%);box-shadow:0 0 12px var(--style-accent)}
.handle::after{content:"↔";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:var(--style-accent);color:var(--style-on-accent);border-radius:50%;width:2rem;height:2rem;display:grid;place-items:center;line-height:1;font-size:1rem}
.lab{position:absolute;top:.6rem;font:700 .72rem var(--style-font-body);text-transform:uppercase;letter-spacing:.06em;background:color-mix(in srgb,var(--style-bg) 80%,transparent);padding:.2rem .5rem;border-radius:999px;line-height:1.2}
.lab.l{left:.6rem;color:var(--style-good,#73bf69)}.lab.r{right:.6rem;color:var(--style-alert,#f2495c)}
.compare input[type=range]{width:100%;margin:.6rem 0 .2rem;accent-color:var(--style-accent)}
.tl-wrap{display:grid;grid-template-columns:minmax(220px,.8fr) 1.6fr;gap:3rem;align-items:center}
.tl-big .kn-bignum{font-size:8rem}
.tl{list-style:none;margin:0;padding:0;position:relative}
.tl::before{content:"";position:absolute;left:5.9rem;top:.6rem;bottom:.6rem;width:2px;background:var(--style-line);transform-origin:top;transform:scaleY(0)}
.tl.go::before{animation:grow 1.4s var(--kn-ease) forwards}
@keyframes grow{to{transform:scaleY(1)}}
.tl li{display:grid;grid-template-columns:5.2rem 1.4rem 1fr;gap:.75rem;padding:.9rem 0;opacity:0;transform:translateY(10px)}
.tl.go li{animation:rise .6s var(--kn-ease) forwards;animation-delay:calc(var(--i)*.45s + .2s)}
@keyframes rise{to{opacity:1;transform:none}}
.tl .at{font:600 1rem var(--style-font-mono);color:var(--style-muted);text-align:right;padding-top:.15rem}
.tl .node-dot{width:.9rem;height:.9rem;border-radius:50%;background:var(--style-muted);margin-top:.35rem;position:relative;z-index:1}
.tl li.warn .node-dot{background:var(--style-warn,#ff9830)}.tl li.bad .node-dot{background:var(--style-alert,#f2495c);box-shadow:0 0 0 6px color-mix(in srgb,var(--style-alert,#f2495c) 25%,transparent)}
.tl strong{font-size:1.3rem}.tl p{margin:.15rem 0 0;color:var(--style-muted);font-size:1.02rem}
.layers{display:grid;grid-template-columns:repeat(4,1fr);gap:1.25rem}
.layer{border:1px solid var(--style-line);border-radius:14px;padding:1.5rem;background:var(--style-bg);opacity:0;transform:translateY(12px)}
.layers.go .layer{animation:rise .6s var(--kn-ease) forwards;animation-delay:calc(var(--i)*.35s)}
.layer h3{margin:1rem 0 .3rem;font-size:1.15rem}.layer p{margin:.4rem 0 0;color:var(--style-muted)}
.verdict{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:var(--style-muted)}
.layer.bad .verdict{color:var(--style-alert,#f2495c)}.layer.info .verdict{color:var(--style-accent)}
.layer.bad{border-color:var(--style-alert,#f2495c)}
.orb{display:block;width:3.2rem;height:3.2rem;border-radius:50%;background:var(--style-good,#73bf69);box-shadow:0 0 28px color-mix(in srgb,var(--style-good,#73bf69) 50%,transparent)}
.orb.bad{background:var(--style-alert,#f2495c);box-shadow:0 0 28px color-mix(in srgb,var(--style-alert,#f2495c) 60%,transparent)}
.layers.go .orb.bad{animation:throb 1.6s 1.2s infinite}
.orb.info{background:var(--style-accent);box-shadow:0 0 28px color-mix(in srgb,var(--style-accent) 50%,transparent)}
@keyframes throb{50%{transform:scale(1.12)}}
.live{display:grid;grid-template-columns:repeat(4,1fr);gap:2rem}
.kn-bignum.small{font-size:4rem}
.pipe{display:flex;align-items:stretch;gap:0;margin:1rem 0 2rem}
.pipe-step{display:flex;align-items:center;flex:1}
.pipe-box{border:1px solid var(--style-line);border-radius:14px;padding:1.1rem;background:var(--style-bg);display:flex;flex-direction:column;gap:.35rem;flex:1;min-height:8rem}
.pipe-box span{color:var(--style-muted);font-size:.92rem}
.pipe-line{width:2.5rem;height:2px;flex:none;background:repeating-linear-gradient(90deg,var(--style-accent) 0 6px,transparent 6px 12px);background-size:12px 2px;animation:flow .7s linear infinite}
@keyframes flow{to{background-position:12px 0}}
.cta{background:var(--style-accent);color:var(--style-on-accent);border:0;border-radius:999px;padding:1rem 1.8rem;font:700 1.1rem var(--style-font-body);cursor:pointer;margin:.5rem 0 2rem}
.cta:hover{filter:brightness(1.08)}
.kn-rule-list{max-width:60ch}
.kn-rule-list li{display:flex;flex-direction:column;gap:.15rem}
.foot{margin-top:3rem}
@media(max-width:900px){.stage,.pair,.tl-wrap{grid-template-columns:1fr}.layers{grid-template-columns:1fr 1fr}.live{grid-template-columns:1fr 1fr}.pipe{flex-direction:column}.pipe-step{flex-direction:column}.pipe-line{width:2px;height:1.5rem;background:repeating-linear-gradient(180deg,var(--style-accent) 0 6px,transparent 6px 12px)}.tl-big .kn-bignum{font-size:5rem}}

.top{padding:4rem 0 5rem;background:radial-gradient(60% 50% at 80% 0%,color-mix(in srgb,var(--style-accent) 14%,transparent),transparent)}
.cockpit{margin-top:2.5rem;border:1px solid var(--style-line);border-radius:18px;background:#05070a;overflow:hidden;transition:box-shadow .5s,border-color .5s}
.cockpit.alarm{border-color:var(--style-alert,#f2495c);box-shadow:0 0 60px color-mix(in srgb,var(--style-alert,#f2495c) 30%,transparent);animation:alarm 1.6s infinite}
@keyframes alarm{50%{box-shadow:0 0 90px color-mix(in srgb,var(--style-alert,#f2495c) 45%,transparent)}}
.cp-bar{display:flex;gap:1rem;align-items:center;flex-wrap:wrap;padding:.8rem 1.2rem;border-bottom:1px solid var(--style-line);font:600 .78rem var(--style-font-mono);letter-spacing:.08em}
.cp-title{color:var(--style-muted)}.cp-src{margin-left:auto;color:var(--style-muted);font-weight:400}
.cp-pill{display:inline-flex;align-items:center;gap:.5rem;padding:.25rem .7rem;border-radius:99px;border:1px solid}
.cp-pill i{width:.55rem;height:.55rem;border-radius:50%;background:currentColor;animation:pingr 1.6s infinite}
.cp-pill.ok{color:var(--style-good,#73bf69)}.cp-pill.bad{color:var(--style-alert,#f2495c)}
.cp-grid{display:grid;grid-template-columns:1.1fr 1fr 1.1fr;gap:1px;background:var(--style-line)}
.cp-grid>*{background:#05070a;padding:1.4rem;min-width:0}
.cp-dial{display:flex;flex-direction:column;align-items:center}
.dial{width:100%;max-width:340px}
.arc{fill:none;stroke-width:18}.arc.bad{stroke:color-mix(in srgb,var(--style-alert,#f2495c) 70%,transparent)}.arc.ok{stroke:color-mix(in srgb,var(--style-good,#73bf69) 70%,transparent)}
.tick{stroke:var(--style-ink);stroke-width:2}.tlabel{fill:var(--style-muted);font:11px var(--style-font-mono)}
.needle{stroke-width:4;stroke-linecap:round}.needle.ok,.hub.ok{stroke:var(--style-good,#73bf69);fill:var(--style-good,#73bf69)}.needle.bad,.hub.bad{stroke:var(--style-alert,#f2495c);fill:var(--style-alert,#f2495c)}
.cp-big{font-size:4rem;line-height:1;letter-spacing:-.03em}.cp-big.ok,.cp-read b.ok{color:var(--style-good,#73bf69)}.cp-big.bad,.cp-read b.bad{color:var(--style-alert,#f2495c)}
.cp-cap{color:var(--style-muted);font-size:.85rem;margin-top:.4rem;text-align:center}
.cp-read{display:flex;justify-content:space-between;align-items:baseline;padding:.7rem 0;border-bottom:1px solid var(--style-line)}
.cp-read span{color:var(--style-muted)}.cp-read b{font-size:1.8rem}
.cp-authors{margin-top:1rem;display:flex;flex-direction:column;gap:.55rem}
.cp-a{display:grid;grid-template-columns:5.5rem 1fr 2rem;gap:.6rem;align-items:center;font-size:.85rem;color:var(--style-muted)}
.cp-a div{height:8px;background:var(--style-line);border-radius:4px;overflow:hidden}.cp-a i{display:block;height:100%}
.cp-a i.ok{background:var(--style-good,#73bf69)}.cp-a i.bad{background:var(--style-alert,#f2495c)}.cp-a b{color:var(--style-ink);text-align:right}
.cp-term{font:.85rem/1.7 var(--style-font-mono);min-height:15rem}
.cp-term p{margin:0}.cp-term .dim{color:var(--style-muted)}.cp-term .cmd{color:var(--style-accent)}.cp-term .bad{color:var(--style-alert,#f2495c);font-weight:700}
.cursor{animation:blink 1s steps(2) infinite}@keyframes blink{50%{opacity:0}}
.cp-ctl{display:flex;gap:.8rem;flex-wrap:wrap;padding:1rem 1.2rem;border-top:1px solid var(--style-line)}
.cp-btn{cursor:pointer;border:1px solid var(--style-line);background:var(--style-surface);color:var(--style-ink);padding:.7rem 1.2rem;border-radius:10px;font:600 .95rem var(--style-font-body)}
.cp-btn.danger{background:var(--style-alert,#f2495c);border-color:transparent;color:#fff}.cp-btn.ghost{background:transparent}
.cp-btn:disabled{opacity:.45;cursor:default}
@media(max-width:900px){.cp-grid{grid-template-columns:1fr}}
.rule{position:relative;max-width:900px}
.rule-axis{position:relative;height:1.4rem;margin-left:9rem;margin-right:4.5rem}
.rule-axis span{position:absolute;transform:translateX(-50%);font-size:.8rem;color:var(--style-muted);white-space:nowrap}
.rule-row{display:flex;align-items:center;gap:1rem;margin:.9rem 0}
.rule-name{width:8rem;flex:none;text-transform:capitalize}
.rule-track{position:relative;flex:1;height:22px;border-radius:6px;background:var(--style-line)}
.rule-track i{position:absolute;left:0;top:0;bottom:0;border-radius:6px;transition:width 1.4s cubic-bezier(.2,.8,.2,1);transition-delay:calc(var(--i)*.25s)}
.rule-track i.ok{background:var(--style-good,#73bf69)}.rule-track i.bad{background:var(--style-alert,#f2495c)}
.rule-line{position:absolute;left:80%;top:-6px;bottom:-6px;width:2px;background:var(--style-ink)}
.rule-row strong{width:3.5rem;flex:none;text-align:right;font-size:1.3rem}
.rule-row strong.bad{color:var(--style-alert,#f2495c)}.rule-row strong.ok{color:var(--style-good,#73bf69)}
`;
