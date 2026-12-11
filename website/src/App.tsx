import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AUTHOR, FAQ, FEATURES, INSTALL, NPM_PUBLISHED, REPO, SECURITY } from './content';


const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Fades and lifts its children in the first time they scroll into view. */
function Reveal({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    if (reduced() || typeof IntersectionObserver === 'undefined') { el.classList.add('in'); return; }
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { el.classList.add('in'); io.disconnect(); } }, { threshold: 0.12 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} className={`reveal ${className}`} style={{ '--d': `${delay}ms` } as CSSProperties}>{children}</div>;
}


/** Layers: [selector, depth (in-flow, + = slower), scroll (fixed background, px per px scrolled), mouse (px)]. */
const LAYERS: [string, { depth?: number; scroll?: number; mouse?: number }][] = [
  ['.grid-dots', { scroll: 0.04 }], ['.b1', { scroll: 0.1 }], ['.b2', { scroll: 0.22 }], ['.b3', { scroll: 0.38 }], ['.kcs', { scroll: 0.3 }],
  ['.hero-text', { depth: 0.08, mouse: -8 }], ['.phone', { depth: -0.1, mouse: 16 }],
  ['h2', { depth: 0.12 }], ['.grid > .reveal:nth-child(3n+2) article', { depth: 0.08 }], ['.grid > .reveal:nth-child(3n+3) article', { depth: -0.05 }],
  ['.node', { depth: 0.06 }], ['.steps > li', { depth: 0.03 }], ['.socials .btn:nth-child(2)', { depth: 0.1 }],
];

/** Parallax: layers move at different speeds while scrolling, the hero follows the pointer, and a bar shows scroll progress. */
function useParallax(progress: { current: HTMLDivElement | null }) {
  useEffect(() => {
    if (reduced()) return;
    type Item = { el: HTMLElement; depth: number; scroll: number; mouse: number; base: number };
    let items: Item[] = [];
    const mouse = { x: 0, y: 0 };
    const fine = matchMedia('(pointer: fine)').matches;
    let raf = 0;
    const measure = () => {
      items = LAYERS.flatMap(([sel, o]) => [...document.querySelectorAll<HTMLElement>(sel)].map((el) => {
        el.style.translate = '';
        const r = el.getBoundingClientRect();
        return { el, depth: o.depth ?? 0, scroll: o.scroll ?? 0, mouse: fine ? o.mouse ?? 0 : 0, base: r.top + scrollY + r.height / 2 };
      }));
      tick();
    };
    const tick = () => {
      raf = 0;
      const sy = scrollY, vh = innerHeight, k = innerWidth < 820 ? 0.5 : 1;
      for (const it of items) {
        const y = (it.depth ? (it.base - (sy + vh / 2)) * it.depth * k : 0) - sy * it.scroll * k + mouse.y * it.mouse;
        it.el.style.translate = `${(mouse.x * it.mouse).toFixed(1)}px ${y.toFixed(1)}px`;
      }
      const max = document.documentElement.scrollHeight - vh;
      if (progress.current) progress.current.style.transform = `scaleX(${max > 0 ? Math.min(1, sy / max) : 0})`;
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(tick); };
    const onMove = (e: PointerEvent) => { mouse.x = e.clientX / innerWidth - 0.5; mouse.y = e.clientY / innerHeight - 0.5; schedule(); };
    const t = window.setTimeout(measure, 60); // after first paint, so layout is settled
    addEventListener('scroll', schedule, { passive: true }); addEventListener('resize', measure); addEventListener('pointermove', onMove, { passive: true });
    return () => { clearTimeout(t); cancelAnimationFrame(raf); removeEventListener('scroll', schedule); removeEventListener('resize', measure); removeEventListener('pointermove', onMove); };
  }, [progress]);
}

const KEYCAPS = ['Esc', 'Tab', '⇧Tab', '^C', '↑', '⏎', '1', '2', '3', '←', '↓', '→'];
/** Solid colour shapes, a drifting dot grid and keycaps floating up: the page background. */
function Background() {
  return (
    <div className="bg" aria-hidden="true">
      <div className="grid-dots" />
      <div className="blob b1" /><div className="blob b2" /><div className="blob b3" />
      <div className="kcs">{KEYCAPS.map((k, i) => <span key={k} className="kc" style={{ left: `${6 + ((i * 37) % 88)}%`, animationDuration: `${22 + ((i * 7) % 16)}s`, animationDelay: `${-(i * 3.3)}s` }}>{k}</span>)}</div>
    </div>
  );
}

/** Inline `code` spans: words wrapped in backticks are not used; known commands are matched instead. */
const C = ({ children }: { children: ReactNode }) => <code>{children}</code>;

function CodeBlock({ code, copyText }: { code: string; copyText?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(copyText ?? code); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard blocked: user can select the text */ }
  };
  return (
    <pre>
      <code>{code}</code>
      <button type="button" className="cp" onClick={copy}>{done ? 'Copied' : 'Copy'}</button>
    </pre>
  );
}

function Nav() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 12);
    on(); window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  return (
    <header className={`nav${scrolled ? ' scrolled' : ''}`}>
      <a className="brand" href="#top"><img src="./favicon.svg" alt="" width={26} height={26} /> ccpocket</a>
      <nav>
        <a href="#features">Features</a><a href="#how">How it works</a><a href="#install">Install</a><a href="#faq">FAQ</a><a href="#contact">Contact</a>
        <a className="gh" href={REPO}>GitHub</a>
      </nav>
    </header>
  );
}

const SCRIPT = '> add dark mode to settings\nWorking…\nAllow Claude to edit src/theme.ts?\n 1. Yes\n 2. No';

/** Types the demo conversation in a loop; `done` is true while Claude is waiting for the answer. */
function useTyper(text: string) {
  const [n, setN] = useState(() => (reduced() ? text.length : 0));
  useEffect(() => {
    if (reduced()) return;
    const t = window.setTimeout(() => setN((v) => (v >= text.length ? 0 : v + 1)), n >= text.length ? 3200 : n === 0 ? 700 : 38);
    return () => window.clearTimeout(t);
  }, [n, text]);
  return { shown: text.slice(0, n), done: n >= text.length };
}

function PhoneMock() {
  const { shown, done } = useTyper(SCRIPT);
  return (
    <div className="phone" aria-hidden="true">
      <div className="screen">
        <div className="ph-bar"><span className="dot" /> My PC · online</div>
        <div className={`ph-card${done ? ' alert' : ''}`}><b>api-server</b><small>main · 2 changed</small><span className={`tag ${done ? 'need' : 'work'}`}>{done ? 'needs you' : 'working'}</span></div>
        <div className="ph-card"><b>landing-page</b><small>feature/hero</small><span className="tag work">working</span></div>
        <div className="ph-card"><b>notes-app</b><small>main · clean</small><span className="tag done">finished</span></div>
        <pre className="ph-term">{shown}<span className="caret" /></pre>
        <div className="ph-keys">{KEYCAPS.map((k) => <i key={k} className={done && k === '1' ? 'hit' : ''}>{k}</i>)}</div>
      </div>
    </div>
  );
}

/** Animated words with real spaces between them (so the text still reads, copies and speaks normally). */
function Words({ words, from }: { words: string[]; from: number }) {
  return <>{words.map((w, i) => <span key={w}>{i > 0 && ' '}<span className="word" style={{ '--i': from + i } as CSSProperties}>{w}</span></span>)}</>;
}

function Hero() {
  return (
    <section className="hero wrap">
      <div className="hero-text">
        <p className="pill">Free · Open source · End-to-end encrypted</p>
        <h1>
          <Words words={['Claude', 'Code,']} from={0} /><br />
          <span className="hl"><Words words={['in', 'your', 'pocket.']} from={2} /></span>
        </h1>
        <p className="lead">Start a task at your desk, walk away, and keep going from your phone. See every VS Code project, read Claude's terminal live, answer its questions, and get a push the moment it needs you.</p>
        <div className="cta">
          <a className="btn primary" href="#install">Install ccpocket</a>
          <a className="btn" href={REPO}>View on GitHub</a>
        </div>
        <p className="fine">Works with Claude Code and VS Code on Linux (Windows and macOS are experimental). No server to rent, no domain to buy.</p>
      </div>
      <PhoneMock />
    </section>
  );
}

function Features() {
  return (
    <div className="band">
      <section id="features" className="wrap">
        <Reveal><h2>Everything you need while away from the keyboard</h2></Reveal>
        <div className="grid">{FEATURES.map((f, i) => <Reveal key={f.title} delay={(i % 3) * 110}><article><h3>{f.title}</h3><p>{f.text}</p></article></Reveal>)}</div>
      </section>
    </div>
  );
}

function How() {
  return (
    <section id="how" className="wrap">
      <Reveal><h2>How it works</h2></Reveal>
      <Reveal delay={120}><div className="flow">
        <div className="node"><b>Phone app</b><small>installable PWA</small></div>
        <div className="link"><i /><i /><small>encrypted</small></div>
        <div className="node"><b>Relay</b><small>on your PC, sees only ciphertext</small></div>
        <div className="link"><i /><i /><small>encrypted</small></div>
        <div className="node"><b>Agent</b><small>runs the real <C>claude</C></small></div>
      </div></Reveal>
      <p className="center dim">The relay listens only on your PC and is published privately to your phone through Tailscale. Keys are made on your devices; the PC's key travels in the QR code, so nobody in the middle can swap it.</p>
    </section>
  );
}

function Install() {
  const [tab, setTab] = useState<'source' | 'npm'>(NPM_PUBLISHED ? 'npm' : 'source');
  const [note, setNote] = useState('Choose a method below, then copy.');
  const copyMain = async () => {
    try { await navigator.clipboard.writeText(INSTALL[tab]); setNote('Copied. Paste it in your terminal.'); }
    catch { setNote('Could not copy automatically — select the text and copy it.'); }
  };
  return (
    <section id="install" className="wrap">
      <Reveal><h2>Install in five steps</h2></Reveal>
      <div className="install-btns">
        <button className="btn primary" type="button" onClick={copyMain}>Copy install command</button>
        <span className="dim small" role="status">{note}</span>
      </div>
      <ol className="steps">
        <li>
          <h3>Get the requirements</h3>
          <ul>
            <li><a href="https://nodejs.org">Node.js 22+</a>, git, VS Code with the <C>code</C> command</li>
            <li><a href="https://code.claude.com/docs/en/quickstart">Claude Code</a> installed and logged in (<C>claude</C> works in a terminal)</li>
            <li>Free <a href="https://tailscale.com/download">Tailscale</a> on your PC <em>and</em> phone, same account. In the Tailscale admin DNS page turn on <b>MagicDNS</b> and <b>HTTPS Certificates</b>.</li>
            <li>Once, on Linux: <C>sudo tailscale set --operator=$USER</C></li>
          </ul>
        </li>
        <li>
          <h3>Install ccpocket</h3>
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'source'} onClick={() => setTab('source')}>From source</button>
            <button role="tab" aria-selected={tab === 'npm'} onClick={() => setTab('npm')}>npm {!NPM_PUBLISHED && <span className="soon">coming soon</span>}</button>
          </div>
          {tab === 'source' ? (
            <div><CodeBlock code={INSTALL.source} /><p className="small dim">Add the <C>alias</C> line to your shell config to keep it.</p></div>
          ) : (
            <div><CodeBlock code={INSTALL.npm} /><p className="small dim">Or install once with <C>npm i -g ccpocket</C>. If npm blocks install scripts, add <C>--allow-scripts</C>.</p></div>
          )}
        </li>
        <li><h3>Check and set up</h3><CodeBlock code={INSTALL.setup} copyText={'ccpocket doctor\nccpocket init'} /></li>
        <li><h3>Pair your phone</h3><p>Open your phone camera, scan the QR code, create your passkey, then check that the 4-digit code on the phone matches your terminal and type <C>y</C>. Leave <C>ccpocket pair</C> running until it finishes.</p></li>
        <li><h3>Add to home screen</h3><p>In your phone browser use <b>Share → Add to Home Screen</b> (iPhone) or <b>⋮ → Install app</b> (Android), then turn on notifications in Settings.</p></li>
      </ol>
      <h3 className="after">Stay up to date</h3>
      <CodeBlock code={INSTALL.update} copyText="ccpocket update" />
    </section>
  );
}

function Security() {
  return (
    <div className="band">
      <section id="security" className="wrap">
        <Reveal><h2>Private by design</h2></Reveal>
        <div className="grid two">{SECURITY.map((s, i) => <Reveal key={s.title} delay={(i % 2) * 120}><article><h3>{s.title}</h3><p>{s.text}</p></article></Reveal>)}</div>
      </section>
    </div>
  );
}

function Author() {
  return (
    <section id="contact" className="wrap">
      <Reveal><h2>Built by {AUTHOR.name}</h2></Reveal>
      <p className="center dim">ccpocket is a free, open source side project. Questions, ideas or bugs? Say hi, or open an issue on GitHub.</p>
      <Reveal delay={150}><div className="socials">
        {AUTHOR.links.map((l) => <a key={l.label} className="btn" href={l.href} rel="noopener noreferrer" target="_blank"><b>{l.label}</b><span className="dim small">{l.handle}</span></a>)}
      </div></Reveal>
    </section>
  );
}

function Faq() {
  return (
    <section id="faq" className="wrap">
      <Reveal><h2>FAQ</h2></Reveal>
      {FAQ.map((f, i) => <Reveal key={f.q} delay={i * 70}><details><summary>{f.q}</summary><p>{f.a}</p></details></Reveal>)}
    </section>
  );
}

export function App() {
  const progress = useRef<HTMLDivElement>(null);
  useParallax(progress);
  return (
    <>
      <div className="progress" ref={progress} aria-hidden="true" />
      <Background />
      <Nav />
      <main id="top"><Hero /><Features /><How /><Install /><Security /><Faq /><Author /></main>
      <footer className="wrap foot">
        <span>Made by {AUTHOR.name} · MIT licensed</span>
        <span>{AUTHOR.links.map((l) => <a key={l.label} href={l.href} rel="noopener noreferrer">{l.label}</a>).reduce<ReactNode[]>((a, x, i) => (i ? [...a, ' · ', x] : [x]), [])} · <a href={`${REPO}/blob/main/SECURITY.md`}>Security</a> · <a href={`${REPO}/blob/main/CONTRIBUTING.md`}>Contribute</a></span>
      </footer>
    </>
  );
}
