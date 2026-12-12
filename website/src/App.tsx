import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AUTHOR, BEATS, FAQ, FEATURES, INSTALL, NPM_PUBLISHED, REPO, SECURITY, WHAT } from './content';

const C = ({ children }: { children: ReactNode }) => <code>{children}</code>;

/* ------------------------------------------------------------------------------------------------------------------
 * One screen at a time. A scroll gesture (wheel, swipe, arrow keys, dots, nav) moves to the next screen with a parallax
 * transition: the next screen slides over, the current one sinks back, shrinks a little and dims. Inside every screen
 * the far layers (outlined word, shapes) travel less than the content and the front layer (.near) travels most.
 * All of it is one CSS transition on transform/translate (see style.css), so it runs on the GPU and stays smooth.
 * Features and Install also step through their own scenes before moving on.
 * ------------------------------------------------------------------------------------------------------------------ */
const SCREENS = [
  { id: 'top', label: 'Intro', scenes: 0, tone: 'ink', word: 'POCKET' },
  { id: 'story', label: 'A day', scenes: 0, tone: 'violet', word: 'A DAY' },
  { id: 'features', label: 'Features', scenes: FEATURES.length, tone: 'ink', word: 'FEATURES' },
  { id: 'how', label: 'How it works', scenes: 0, tone: 'aqua', word: 'FLOW' },
  { id: 'install', label: 'Install', scenes: 5, tone: 'violet', word: 'SETUP' },
  { id: 'security', label: 'Privacy', scenes: 0, tone: 'ink', word: 'PRIVATE' },
  { id: 'faq', label: 'FAQ & contact', scenes: 0, tone: 'aqua', word: 'HELLO' },
] as const;
type ScreenId = (typeof SCREENS)[number]['id'];
const LAST = SCREENS.length - 1;
const MOVE_MS = 1000; // keep equal to --move in style.css
const STEP_MS = 600;  // scene to scene inside a screen
const indexOf = (id: string) => SCREENS.findIndex((s) => s.id === id);
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

type Nav = { i: number; from: number | null; sub: Record<string, number> };
const firstNav = (): Nav => ({ i: Math.max(0, indexOf(location.hash.slice(1))), from: null, sub: { features: 0, install: 0 } });

/** The active screen's own scroll area: long content on small screens scrolls there before the page moves on. */
const activeContent = () => document.querySelector<HTMLElement>('.scr.on .content');
const room = (dir: 1 | -1) => {
  const el = activeContent();
  return !!el && (dir > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 2 : el.scrollTop > 2);
};

function useFullpage() {
  const [nav, setNav] = useState<Nav>(firstNav);
  const cur = useRef(nav);
  const busyUntil = useRef(0);
  const settle = useRef(0);

  const commit = useCallback((next: Nav, ms: number) => {
    cur.current = next;
    setNav(next);
    busyUntil.current = performance.now() + (reduced() ? 0 : ms);
  }, []);

  const go = useCallback((target: number, sub?: number) => {
    const c = cur.current;
    const t = Math.max(0, Math.min(LAST, target));
    if (t === c.i) return;
    const s = SCREENS[t]!;
    commit({ i: t, from: c.i, sub: s.scenes ? { ...c.sub, [s.id]: sub ?? (t > c.i ? 0 : s.scenes - 1) } : c.sub }, MOVE_MS);
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => { cur.current = { ...cur.current, from: null }; setNav(cur.current); }, (reduced() ? 0 : MOVE_MS) + 80);
  }, [commit]);

  const pick = useCallback((id: string, k: number) => { const c = cur.current; commit({ ...c, sub: { ...c.sub, [id]: k } }, STEP_MS); }, [commit]);

  const step = useCallback((dir: 1 | -1) => {
    const c = cur.current;
    const s = SCREENS[c.i]!;
    const k = (c.sub[s.id] ?? 0) + dir;
    if (s.scenes && k >= 0 && k < s.scenes) { pick(s.id, k); return; }
    go(c.i + dir);
  }, [go, pick]);

  useEffect(() => {
    const free = () => performance.now() >= busyUntil.current;

    // Wheel: one gesture = one move. A trackpad fires a long stream of events (with inertia); only a pause of
    // 220 ms starts a new gesture, so a single flick never skips screens.
    let acc = 0, lastWheel = 0, spent = false;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * innerHeight : e.deltaY;
      if (!dy) return;
      const dir = dy > 0 ? 1 : -1;
      const now = performance.now();
      if (now - lastWheel > 220) { spent = false; acc = 0; }
      lastWheel = now;
      if (room(dir)) {
        spent = true; // this gesture scrolls the screen's own content; reaching its end does not jump to the next screen
        const el = activeContent();
        if (el && !el.contains(e.target as Node)) { e.preventDefault(); el.scrollBy(0, dy); }
        return;
      }
      e.preventDefault();
      if (spent || !free()) return;
      acc += dy;
      if (Math.abs(acc) >= 24) { spent = true; acc = 0; step(dir); }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target instanceof HTMLElement ? e.target : document.body;
      if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
      let dir: 0 | 1 | -1 = 0;
      if (e.key === 'ArrowDown' || e.key === 'PageDown') dir = 1;
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') dir = -1;
      else if (e.key === ' ' && !t.closest('button, a, summary')) dir = e.shiftKey ? -1 : 1;
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); if (free()) go(e.key === 'Home' ? 0 : LAST); return; }
      if (!dir) return;
      e.preventDefault();
      if (room(dir)) { activeContent()?.scrollBy({ top: dir * innerHeight * 0.6, behavior: reduced() ? 'auto' : 'smooth' }); return; }
      if (free()) step(dir);
    };

    // Touch: a vertical swipe of 50 px moves one screen, unless it scrolled the screen's own content.
    let tx = 0, ty = 0, top0 = 0, touching = false;
    const onStart = (e: TouchEvent) => {
      touching = e.touches.length === 1;
      if (!touching) return;
      tx = e.touches[0]!.clientX; ty = e.touches[0]!.clientY; top0 = activeContent()?.scrollTop ?? 0;
    };
    const onMove = (e: TouchEvent) => {
      const p = e.touches[0]; if (!p) return;
      if (Math.abs(p.clientX - tx) > Math.abs(p.clientY - ty)) return; // sideways: let code blocks scroll
      const el = activeContent();
      if (!el || el.scrollHeight <= el.clientHeight + 2) e.preventDefault(); // nothing to scroll: no browser bounce
    };
    const onEnd = (e: TouchEvent) => {
      if (!touching) return;
      touching = false;
      const dy = ty - (e.changedTouches[0]?.clientY ?? ty);
      if (Math.abs(dy) < 50 || !free()) return;
      const el = activeContent();
      if (el && Math.abs(el.scrollTop - top0) > 2) return;
      const dir = dy > 0 ? 1 : -1;
      if (!room(dir)) step(dir);
    };

    const onHash = () => {
      // Browsers without `overflow: clip` scroll the stage to the #target before this runs; put it back.
      document.querySelector('.stage')?.scrollTo(0, 0);
      const k = indexOf(location.hash.slice(1)); if (k >= 0) go(k);
    };

    addEventListener('wheel', onWheel, { passive: false });
    addEventListener('keydown', onKey);
    addEventListener('touchstart', onStart, { passive: true });
    addEventListener('touchmove', onMove, { passive: false });
    addEventListener('touchend', onEnd);
    addEventListener('hashchange', onHash);
    return () => {
      removeEventListener('wheel', onWheel); removeEventListener('keydown', onKey);
      removeEventListener('touchstart', onStart); removeEventListener('touchmove', onMove); removeEventListener('touchend', onEnd);
      removeEventListener('hashchange', onHash);
    };
  }, [go, step]);

  // keep the address bar in sync so a screen can be linked to (#install)
  useEffect(() => {
    const want = nav.i === 0 ? '' : `#${SCREENS[nav.i]!.id}`;
    if (location.hash !== want) history.replaceState(null, '', want || location.pathname + location.search);
  }, [nav.i]);

  useEffect(() => () => clearTimeout(settle.current), []);
  return { nav, go, step, pick };
}

/* ------------------------------------------------------------------ phone scenes ------------------------------------------------------------------ */
const KEYCAPS = ['Esc', 'Tab', '⇧Tab', '^C', '↑', '⏎', '1', '2', '3', '←', '↓', '→'];
const SCENES = ['projects', 'terminal', 'keys', 'git', 'push', 'lock'] as const;
type SceneId = (typeof SCENES)[number];

function SceneScreen({ id }: { id: SceneId }) {
  switch (id) {
    case 'projects': return (<>
      <div className="ph-bar"><span className="dot" /> My PC · online</div>
      <div className="ph-card alert"><b>api-server</b><small>main · 2 changed</small><span className="tag need">needs you</span></div>
      <div className="ph-card"><b>landing-page</b><small>feature/hero</small><span className="tag work">working</span></div>
      <div className="ph-card"><b>notes-app</b><small>main · clean</small><span className="tag done">finished</span></div>
      <div className="ph-card"><b>mobile-client</b><small>fix/login</small><span className="tag done">idle</span></div>
    </>);
    case 'terminal': return (<>
      <div className="ph-bar">api-server · terminal</div>
      <pre className="ph-term tall">{'> add dark mode to settings\n\nI will update src/theme.ts and the settings page.\n\n● Edit src/theme.ts\n● Edit src/Settings.tsx\n\nAllow Claude to run npm test?\n 1. Yes\n 2. No'}<span className="caret" /></pre>
      <div className="ph-compose">Message Claude…</div>
    </>);
    case 'keys': return (<>
      <div className="ph-bar">api-server · terminal</div>
      <pre className="ph-term">{'Allow Claude to edit src/app.ts?\n 1. Yes\n 2. No'}</pre>
      <div className="ph-keys">{KEYCAPS.map((k, i) => <i key={k} style={{ '--k': i } as CSSProperties}>{k}</i>)}</div>
    </>);
    case 'git': return (<>
      <div className="ph-bar">api-server · changes · main</div>
      {[['M', 'src/theme.ts', '+24 −3'], ['M', 'src/Settings.tsx', '+11 −0'], ['A', 'src/dark.css', '+58']].map(([k, f, d]) => <div key={f} className="ph-file"><b className={k === 'A' ? 'add' : 'mod'}>{k}</b><span>{f}</span><small>{d}</small></div>)}
      <div className="ph-compose">Add dark mode</div>
      <div className="ph-row"><span className="ph-btn">Commit</span><span className="ph-btn solid">Push</span><span className="ph-btn">Pull</span></div>
    </>);
    case 'push': return (<>
      <div className="lockscreen"><b>9:41</b><small>Friday</small></div>
      <div className="notif n1"><i>cc</i><div><b>api-server needs you</b><small>Allow Claude to run npm test?</small></div></div>
      <div className="notif n2"><i>cc</i><div><b>landing-page finished</b><small>Claude is done. Tap to review.</small></div></div>
    </>);
    case 'lock': return (<>
      <div className="lockscreen"><b>ccpocket</b><small>Locked</small></div>
      <div className="fp" aria-hidden="true"><span /></div>
      <div className="center-text">Touch to unlock</div>
    </>);
  }
}

function Phone({ scene }: { scene: number }) {
  return (
    <div className="phone" aria-hidden="true">
      <div className="screen">
        {SCENES.map((id, i) => <div key={id} data-scene={id} className={`scene${scene === i ? ' on' : ''}`}><SceneScreen id={id} /></div>)}
      </div>
    </div>
  );
}

function CodeBlock({ code, copyText }: { code: string; copyText?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(copyText ?? code); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard blocked: the text can still be selected */ }
  };
  return <pre><code>{code}</code><button type="button" className="cp" onClick={copy}>{done ? 'Copied' : 'Copy'}</button></pre>;
}

function Rail({ items, active, onPick, label }: { items: string[]; active: number; onPick: (k: number) => void; label: string }) {
  return (
    <div className="rail" role="tablist" aria-label={label}>
      {items.map((t, k) => <button key={t} type="button" role="tab" aria-selected={active === k} aria-label={t} className={active === k ? 'on' : ''} onClick={() => onPick(k)} />)}
    </div>
  );
}

/* ------------------------------------------------------------------ screens ------------------------------------------------------------------ */
function Intro({ onInstall }: { onInstall: () => void }) {
  return (
    <div className="hero">
      <div className="hero-text">
        <p className="pill">Free · Open source · End-to-end encrypted</p>
        <h1>Claude Code,{' '}<br /><span className="hl">in your pocket.</span></h1>
        <p className="lead">Start a task at your desk, walk away, and keep going from your phone. See every VS Code project, read Claude's terminal live, answer its questions, and get a push the moment it needs you.</p>
        <div className="cta">
          <button type="button" className="btn primary" onClick={onInstall}>Install ccpocket</button>
          <a className="btn" href={REPO}>View on GitHub</a>
        </div>
      </div>
      <div className="near"><Phone scene={0} /></div>
    </div>
  );
}

function Story() {
  return (
    <div className="centered">
      <h2>A day with ccpocket</h2>
      <p className="lede">{WHAT}</p>
      <div className="beats-row near">{BEATS.map((b) => <div key={b.n} className="beat"><span>{b.n}</span><h3>{b.title}</h3><p>{b.text}</p></div>)}</div>
    </div>
  );
}

function Features({ i, onPick }: { i: number; onPick: (k: number) => void }) {
  return (
    <div className="split">
      <div>
        <h2 className="left">Everything you need while away from the keyboard</h2>
        <div className="feature-stack">
          {FEATURES.map((f, k) => (
            <div key={f.title} className={`feature${i === k ? ' on' : ''}`} aria-hidden={i !== k}>
              <span className="num">0{k + 1}</span><h3>{f.title}</h3><p>{f.text}</p>
            </div>
          ))}
        </div>
        <Rail items={FEATURES.map((f) => f.title)} active={i} onPick={onPick} label="Features" />
      </div>
      <div className="near"><Phone scene={i} /></div>
    </div>
  );
}

function How() {
  return (
    <div className="centered">
      <h2>How it works</h2>
      <div className="flow near">
        <div className="node"><b>Phone app</b><small>installable PWA</small></div>
        <div className="link"><i /><i /><small>encrypted</small></div>
        <div className="node"><b>Relay</b><small>on your PC, sees only ciphertext</small></div>
        <div className="link"><i /><i /><small>encrypted</small></div>
        <div className="node"><b>Agent</b><small>runs the real <C>claude</C></small></div>
      </div>
      <p className="lede">The relay listens only on your PC and is published privately to your phone through Tailscale. Keys are made on your devices; the PC's key travels in the QR code, so nobody in the middle can swap it.</p>
    </div>
  );
}

function Install({ i, onPick }: { i: number; onPick: (k: number) => void }) {
  const [tab, setTab] = useState<'source' | 'npm'>(NPM_PUBLISHED ? 'npm' : 'source');
  const [note, setNote] = useState('');
  const copyMain = async () => {
    try { await navigator.clipboard.writeText(INSTALL[tab]); setNote('Copied. Paste it in your terminal.'); }
    catch { setNote('Could not copy automatically. Select the text and copy it.'); }
  };
  const steps: { title: string; body: ReactNode }[] = [
    { title: 'Get the requirements', body: (
      <ul>
        <li><a href="https://nodejs.org">Node.js 22+</a>, git, VS Code with the <C>code</C> command</li>
        <li><a href="https://code.claude.com/docs/en/quickstart">Claude Code</a> installed and logged in (<C>claude</C> works in a terminal)</li>
        <li>Free <a href="https://tailscale.com/download">Tailscale</a> on your PC <em>and</em> phone, same account. In the Tailscale admin DNS page turn on <b>MagicDNS</b> and <b>HTTPS Certificates</b>.</li>
        <li>Once, on Linux: <C>sudo tailscale set --operator=$USER</C></li>
      </ul>) },
    { title: 'Install ccpocket', body: (
      <>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'source'} onClick={() => setTab('source')}>From source</button>
          <button role="tab" aria-selected={tab === 'npm'} onClick={() => setTab('npm')}>npm {!NPM_PUBLISHED && <span className="soon">coming soon</span>}</button>
        </div>
        {tab === 'source' ? <CodeBlock code={INSTALL.source} /> : <CodeBlock code={INSTALL.npm} />}
        <div className="install-btns"><button className="btn primary" type="button" onClick={copyMain}>Copy install command</button><span className="dim small" role="status">{note}</span></div>
      </>) },
    { title: 'Check and set up', body: <><CodeBlock code={INSTALL.setup} copyText={'ccpocket doctor\nccpocket init'} /><p className="small dim">Update later with <C>ccpocket update</C>.</p></> },
    { title: 'Pair your phone', body: <p>Open your phone camera, scan the QR code, create your passkey, then check that the 4-digit code on the phone matches your terminal and type <C>y</C>. Leave <C>ccpocket pair</C> running until it finishes.</p> },
    { title: 'Add to home screen', body: <p>In your phone browser use <b>Share → Add to Home Screen</b> (iPhone) or <b>⋮ → Install app</b> (Android), then turn on notifications in Settings.</p> },
  ];
  return (
    <div className="split install">
      <div>
        <h2 className="left">Install in five steps</h2>
        <p className="dim">About ten minutes. Everything is free.</p>
        <Rail items={steps.map((s) => s.title)} active={i} onPick={onPick} label="Install steps" />
      </div>
      <div className="near istack">
        {steps.map((s, k) => (
          <div key={s.title} className={`istep${i === k ? ' on' : ''}`} aria-hidden={i !== k} inert={i !== k}>
            <span className="num">0{k + 1}</span><h3>{s.title}</h3><div className="ibody">{s.body}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Security() {
  return (
    <div className="centered">
      <h2>Private by design</h2>
      <div className="grid two near">{SECURITY.map((s) => <article key={s.title}><h3>{s.title}</h3><p>{s.text}</p></article>)}</div>
    </div>
  );
}

function Faq() {
  return (
    <div className="faq-grid">
      <div>
        <h2 className="left">FAQ</h2>
        {FAQ.map((f) => <details key={f.q}><summary>{f.q}</summary><p>{f.a}</p></details>)}
      </div>
      <div className="near">
        <h2 className="left">Built by {AUTHOR.name}</h2>
        <p className="dim">ccpocket is a free, open source side project. Questions, ideas or bugs? Say hi, or open an issue on GitHub.</p>
        <div className="socials">{AUTHOR.links.map((l) => <a key={l.label} className="btn" href={l.href} rel="noopener noreferrer" target="_blank"><b>{l.label}</b><span className="dim small">{l.handle}</span></a>)}</div>
        <p className="foot dim small">MIT licensed · <a href={`${REPO}/blob/main/SECURITY.md`}>Security</a> · <a href={`${REPO}/blob/main/CONTRIBUTING.md`}>Contribute</a></p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ app ------------------------------------------------------------------ */
export function App() {
  const { nav, go, step, pick } = useFullpage();
  const [ready, setReady] = useState(false); // no transitions on the very first paint (e.g. opening /#install)
  useEffect(() => {
    let b = 0;
    const a = requestAnimationFrame(() => { b = requestAnimationFrame(() => setReady(true)); });
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); };
  }, []);

  const to = (id: ScreenId) => go(indexOf(id));
  const here = SCREENS[nav.i]!;
  const link = (id: ScreenId, text: string) => (
    <a href={`#${id}`} aria-current={here.id === id ? 'true' : undefined} onClick={(e) => { e.preventDefault(); to(id); }}>{text}</a>
  );
  const bodies: Record<ScreenId, ReactNode> = {
    top: <Intro onInstall={() => to('install')} />,
    story: <Story />,
    features: <Features i={nav.sub.features ?? 0} onPick={(k) => pick('features', k)} />,
    how: <How />,
    install: <Install i={nav.sub.install ?? 0} onPick={(k) => pick('install', k)} />,
    security: <Security />,
    faq: <Faq />,
  };
  const counts = SCREENS.map((s) => s.scenes || 1);
  const total = counts.reduce((a, b) => a + b, 0) - 1;
  const pos = counts.slice(0, nav.i).reduce((a, b) => a + b, 0) + (here.scenes ? nav.sub[here.id] ?? 0 : 0);

  return (
    <div className={`stage${ready ? ' ready' : ''}`}>
      <div className="progress" style={{ transform: `scaleX(${pos / total})` }} aria-hidden="true" />
      <header className="nav">
        <a className="brand" href="#top" onClick={(e) => { e.preventDefault(); go(0); }}><img src="./favicon.svg" alt="" width={26} height={26} /> ccpocket</a>
        <nav>
          {link('features', 'Features')}{link('how', 'How it works')}{link('install', 'Install')}{link('security', 'Privacy')}{link('faq', 'FAQ')}
          <a className="gh" href={REPO}>GitHub</a>
        </nav>
      </header>
      <nav className="dots" aria-label="Screens">
        {SCREENS.map((s, k) => <button key={s.id} type="button" className={nav.i === k ? 'on' : ''} aria-label={s.label} aria-current={nav.i === k} onClick={() => go(k)}><span>{s.label}</span></button>)}
      </nav>
      <main>
        {SCREENS.map((s, k) => {
          const place = k === nav.i ? 'on' : k < nav.i ? 'past' : 'future';
          // The screen we came from stays visible until the transition ends. Direct neighbours stay painted so the next move
          // starts instantly, except during a jump (nav link, dot, Home/End): then only the two screens involved are shown, so
          // nothing in between flies past.
          const jumping = nav.from !== null && Math.abs(nav.from - nav.i) > 1;
          const shown = k === nav.i || k === nav.from || (!jumping && Math.abs(k - nav.i) === 1);
          return (
            <section key={s.id} id={s.id} aria-label={s.label} inert={k !== nav.i}
              className={`scr tone-${s.tone} ${place}${k === nav.from ? ' from' : ''}${shown ? ' shown' : ''}`} style={{ zIndex: k + 1 }}>
              <div className="grid-dots" aria-hidden="true" />
              <div className="shape s1" aria-hidden="true" />
              <div className="shape s2" aria-hidden="true" />
              <div className="ghost" aria-hidden="true">{s.word}</div>
              <div className="content"><div className="body">{bodies[s.id]}</div></div>
              {k === 0 && <button type="button" className="hint" onClick={() => step(1)}>Scroll<i /></button>}
            </section>
          );
        })}
      </main>
    </div>
  );
}
