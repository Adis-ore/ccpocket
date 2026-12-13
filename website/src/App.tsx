import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { AUTHOR, BEATS, FAQ, FEATURES, INSTALL, NPM_PUBLISHED, REPO, SECURITY, WHAT } from './content';
import { Mark, Phone3D } from './Phone3D';
import { runStage } from './stage';

/* ------------------------------------------------------------------------------------------------------------------
 * A normal long page with eased scrolling. One 3D phone stays fixed behind the text and keeps turning, moving and
 * changing its screen as you scroll (see stage.ts). Each section says where the phone should be (data-pose), what its
 * screen shows (data-scene) and which chapter it belongs to (data-chapter). Text rises into place as it arrives (.rv).
 * ------------------------------------------------------------------------------------------------------------------ */
const CHAPTERS = [
  { id: 'top', label: 'Intro' }, { id: 'day', label: 'A day' }, { id: 'features', label: 'Features' },
  { id: 'privacy', label: 'Privacy' }, { id: 'install', label: 'Install' }, { id: 'faq', label: 'FAQ' },
] as const;
const d = (i: number) => ({ '--d': i }) as CSSProperties;
const C = ({ children }: { children: ReactNode }) => <code>{children}</code>;

function CodeBlock({ code, copyText }: { code: string; copyText?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(copyText ?? code); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard blocked: the text can still be selected */ }
  };
  return (
    <div className="code">
      <div className="code-bar"><span>Terminal</span><button type="button" className="cp" onClick={copy}>{done ? 'Copied' : 'Copy'}</button></div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

function InstallSteps() {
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
          <button type="button" role="tab" aria-selected={tab === 'source'} onClick={() => setTab('source')}>From source</button>
          <button type="button" role="tab" aria-selected={tab === 'npm'} onClick={() => setTab('npm')}>npm {!NPM_PUBLISHED && <span className="soon">coming soon</span>}</button>
        </div>
        {tab === 'source' ? <CodeBlock code={INSTALL.source} /> : <CodeBlock code={INSTALL.npm} />}
        <div className="install-btns"><button className="pillbtn" type="button" onClick={copyMain}>Copy install command</button><span className="note" role="status">{note}</span></div>
      </>) },
    { title: 'Check and set up', body: <><CodeBlock code={INSTALL.setup} copyText={'ccpocket doctor\nccpocket init'} /><p>Update later with <C>ccpocket update</C>.</p></> },
    { title: 'Pair your phone', body: <p>Open your phone camera, scan the QR code, create your passkey, then check that the 4-digit code on the phone matches your terminal and type <C>y</C>. Leave <C>ccpocket pair</C> running until it finishes. Only want to share projects with friends? Run <C>ccpocket init --no-pair</C> and skip this.</p> },
    { title: 'Add to home screen', body: <p>In your phone browser use <b>Share → Add to Home Screen</b> (iPhone) or <b>⋮ → Install app</b> (Android), then turn on notifications in Settings.</p> },
  ];
  return (
    <ol className="steps">
      {steps.map((s, k) => <li key={s.title} className="rv" style={d(k)}><span className="n">0{k + 1}</span><div><h3>{s.title}</h3>{s.body}</div></li>)}
    </ol>
  );
}

const FLOW: [string, ReactNode][] = [
  ['Phone app', 'An installable web app. It seals every message before it leaves the phone.'],
  ['Relay', 'Runs on your PC and forwards ciphertext it cannot read.'],
  ['Agent', <>Runs the real <C>claude</C> in your VS Code projects.</>],
];

export function App() {
  useEffect(() => runStage(), []);
  return (
    <>
      <Phone3D />
      <header className="nav">
        <a className="brand" href="#top"><Mark /> ccpocket</a>
        <nav className="links" aria-label="Sections">
          <a href="#features" data-nav="features">Features</a>
          <a href="#privacy" data-nav="privacy">Privacy</a>
          <a href="#install" data-nav="install">Install</a>
          <a href="#faq" data-nav="faq">FAQ</a>
        </nav>
        <div className="acts"><a className="chip" href={REPO}>GitHub</a><a className="pillbtn" href="#install">Get it free</a></div>
      </header>
      <nav className="dots" aria-label="Chapters">
        {CHAPTERS.map((c) => <a key={c.id} href={`#${c.id}`} data-dot={c.id} aria-label={c.label}><span>{c.label}</span></a>)}
      </nav>

      <main>
        <section id="top" className="sec hero" data-pose="top" data-scene="push" data-chapter="top" tabIndex={-1}>
          <p className="lbl rv">Free · open source · end-to-end encrypted</p>
          <h1 className="rv" style={d(1)}>Claude Code<br />in your pocket</h1>
          <p className="sub rv" style={d(2)}>Watch and steer the Claude Code sessions in your VS Code projects from your phone.</p>
          <a className="cue rv" style={d(3)} href="#day" aria-label="Read on"><i /></a>
        </section>

        <section id="day" className="sec l tall" data-pose="day" data-scene="projects" data-chapter="day" tabIndex={-1}>
          <div className="txt">
            <p className="lbl rv">A day with ccpocket</p>
            <h2 className="rv" style={d(1)}>Start a task at your desk. <span className="dim">Finish it from anywhere.</span></h2>
            <p className="rv" style={d(2)}>{WHAT}</p>
            <ol className="beats">
              {BEATS.map((b, k) => <li key={b.n} className="rv" style={d(3 + k)}><span>0{b.n}</span><div><b>{b.title}</b><small>{b.text}</small></div></li>)}
            </ol>
            <a className="pillbtn rv" style={d(7)} href="#features">Explore features</a>
          </div>
        </section>

        {FEATURES.map((f, k) => (
          <section key={f.title} id={k === 0 ? 'features' : `feature-${k + 1}`} className={`sec ${k % 2 ? 'l' : 'r'}`}
            data-pose={`f${k}`} data-scene={f.scene} data-chapter="features" tabIndex={-1}>
            <div className="txt">
              <p className="lbl rv">Feature <b>0{k + 1}</b> / 0{FEATURES.length}</p>
              <h2 className="rv" style={d(1)}>{f.title}. <span className="dim">{f.tag}</span></h2>
              <p className="rv" style={d(2)}>{f.text}</p>
            </div>
          </section>
        ))}

        <section id="privacy" className="sec statement" data-pose="privacy" data-scene="off" data-chapter="privacy" tabIndex={-1}>
          <p className="lbl rv">Privacy</p>
          <h2 className="huge rv" style={d(1)}>Private<br />by design</h2>
          <p className="sub rv" style={d(2)}>End-to-end encrypted. Your code and prompts stay between your PC and your phone.</p>
        </section>

        <section id="how" className="sec l tall" data-pose="how" data-scene="lock" data-chapter="privacy" tabIndex={-1}>
          <div className="txt">
            <p className="lbl rv">How it works</p>
            <h2 className="rv" style={d(1)}>Three small parts. <span className="dim">Your code never leaves your PC.</span></h2>
            <ol className="flow">{FLOW.map(([t, s], k) => <li key={t} className="rv" style={d(2 + k)}><b>{t}</b><small>{s}</small></li>)}</ol>
            <p className="rv" style={d(5)}>The relay listens only on your PC and reaches your phone privately through Tailscale. Keys are made on your devices, and the PC's key travels in the QR code, so nobody in the middle can swap it.</p>
          </div>
        </section>

        <section id="security" className="sec r tall" data-pose="security" data-scene="lock" data-chapter="privacy" tabIndex={-1}>
          <div className="txt wide">
            <p className="lbl rv">Security</p>
            <h2 className="rv" style={d(1)}>Locked down <span className="dim">by default.</span></h2>
            <div className="sgrid">{SECURITY.map((s, k) => <article key={s.title} className="rv" style={d(2 + k)}><h3>{s.title}</h3><p>{s.text}</p></article>)}</div>
          </div>
        </section>

        <section id="install" className="sec l install" data-pose="install" data-scene="projects" data-chapter="install" tabIndex={-1}>
          <div className="txt wide">
            <p className="lbl rv">Install</p>
            <h2 className="rv" style={d(1)}>About ten minutes. <span className="dim">Everything is free.</span></h2>
            <InstallSteps />
          </div>
        </section>

        <section id="faq" className="sec faq" data-pose="faq" data-scene="projects" data-chapter="faq" tabIndex={-1}>
          <div className="faq-grid">
            <div>
              <p className="lbl rv">FAQ</p>
              <h2 className="rv" style={d(1)}>Questions, <span className="dim">answered.</span></h2>
              {FAQ.map((f) => <details key={f.q}><summary>{f.q}</summary><p>{f.a}</p></details>)}
            </div>
            <div>
              <p className="lbl rv">Contact</p>
              <h2 className="rv" style={d(1)}>Built by {AUTHOR.name}</h2>
              <p className="rv" style={d(2)}>ccpocket is a free, open source side project. Questions, ideas or bugs? Say hi, or open an issue on GitHub.</p>
              <div className="socials">
                {AUTHOR.links.map((l) => <a key={l.label} href={l.href} rel="noopener noreferrer" target="_blank"><b>{l.label}</b><span>{l.handle}</span></a>)}
              </div>
            </div>
          </div>
          <footer className="foot">
            <span><Mark size={20} /> ccpocket</span>
            <span>MIT licensed · <a href={`${REPO}/blob/main/SECURITY.md`}>Security</a> · <a href={`${REPO}/blob/main/CONTRIBUTING.md`}>Contribute</a> · <a href={REPO}>GitHub</a></span>
          </footer>
        </section>
      </main>
    </>
  );
}
