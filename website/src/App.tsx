import { useState, type ReactNode } from 'react';
import { AUTHOR, FAQ, FEATURES, INSTALL, NPM_PUBLISHED, REPO, SECURITY } from './content';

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
  return (
    <header className="nav">
      <a className="brand" href="#top"><img src="./favicon.svg" alt="" width={26} height={26} /> ccpocket</a>
      <nav>
        <a href="#features">Features</a><a href="#how">How it works</a><a href="#install">Install</a><a href="#faq">FAQ</a><a href="#contact">Contact</a>
        <a className="gh" href={REPO}>GitHub</a>
      </nav>
    </header>
  );
}

function PhoneMock() {
  const keys = ['Esc', 'Tab', '⇧Tab', '^C', '↑', '⏎', '1', '2', '3', '←', '↓', '→'];
  return (
    <div className="phone" aria-hidden="true">
      <div className="screen">
        <div className="ph-bar"><span className="dot" /> My PC · online</div>
        <div className="ph-card"><b>api-server</b><small>main · 2 changed</small><span className="tag need">needs you</span></div>
        <div className="ph-card"><b>landing-page</b><small>feature/hero</small><span className="tag work">working</span></div>
        <div className="ph-card"><b>notes-app</b><small>main · clean</small><span className="tag done">finished</span></div>
        <pre className="ph-term">{'Allow Claude to edit src/app.ts?\n 1. Yes\n 2. No'}</pre>
        <div className="ph-keys">{keys.map((k) => <i key={k}>{k}</i>)}</div>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <section className="hero wrap">
      <div className="hero-text">
        <p className="pill">Free · Open source · End-to-end encrypted</p>
        <h1>Claude Code,<br /><span className="grad">in your pocket.</span></h1>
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
    <section id="features" className="wrap">
      <h2>Everything you need while away from the keyboard</h2>
      <div className="grid">{FEATURES.map((f) => <article key={f.title}><h3>{f.title}</h3><p>{f.text}</p></article>)}</div>
    </section>
  );
}

function How() {
  return (
    <section id="how" className="wrap">
      <h2>How it works</h2>
      <div className="flow">
        <div className="node"><b>Phone app</b><small>installable PWA</small></div>
        <div className="arrow">⇄<small>encrypted</small></div>
        <div className="node"><b>Relay</b><small>on your PC, sees only ciphertext</small></div>
        <div className="arrow">⇄<small>encrypted</small></div>
        <div className="node"><b>Agent</b><small>runs the real <C>claude</C></small></div>
      </div>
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
      <h2>Install in five steps</h2>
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
    <section id="security" className="wrap">
      <h2>Private by design</h2>
      <div className="grid two">{SECURITY.map((s) => <article key={s.title}><h3>{s.title}</h3><p>{s.text}</p></article>)}</div>
    </section>
  );
}

function Author() {
  return (
    <section id="contact" className="wrap">
      <h2>Built by {AUTHOR.name}</h2>
      <p className="center dim">ccpocket is a free, open source side project. Questions, ideas or bugs? Say hi, or open an issue on GitHub.</p>
      <div className="socials">
        {AUTHOR.links.map((l) => <a key={l.label} className="btn" href={l.href} rel="noopener noreferrer" target="_blank"><b>{l.label}</b><span className="dim small">{l.handle}</span></a>)}
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section id="faq" className="wrap">
      <h2>FAQ</h2>
      {FAQ.map((f) => <details key={f.q}><summary>{f.q}</summary><p>{f.a}</p></details>)}
    </section>
  );
}

export function App() {
  return (
    <>
      <Nav />
      <main id="top"><Hero /><Features /><How /><Install /><Security /><Faq /><Author /></main>
      <footer className="wrap foot">
        <span>Made by {AUTHOR.name} · MIT licensed</span>
        <span>{AUTHOR.links.map((l) => <a key={l.label} href={l.href} rel="noopener noreferrer">{l.label}</a>).reduce<ReactNode[]>((a, x, i) => (i ? [...a, ' · ', x] : [x]), [])} · <a href={`${REPO}/blob/main/SECURITY.md`}>Security</a> · <a href={`${REPO}/blob/main/CONTRIBUTING.md`}>Contribute</a></span>
      </footer>
    </>
  );
}
