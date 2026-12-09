import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { looksPaired } from '../lib/identity';

const CMD = 'npx ccpocket@latest init';

export function Landing() {
  const [copied, setCopied] = useState(false);
  if (looksPaired()) return <Navigate to="/app" replace />;
  const copy = async () => { try { await navigator.clipboard.writeText(CMD); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked: the text is selectable */ } };
  return (
    <main className="page stack" data-testid="landing">
      <header>
        <h1 style={{ fontSize: '1.8rem' }}>ccpocket</h1>
        <p style={{ fontSize: '1.1rem' }}>Keep your Claude Code projects moving from your phone.</p>
        <p className="dim">Watch every VS Code project open on your PC, answer Claude's questions, review git changes, commit and push, and get a notification the moment Claude finishes — then sign off from the couch.</p>
      </header>

      <section className="card stack">
        <h2 style={{ marginTop: 0 }}>Set it up in one command</h2>
        <p className="small dim">On the PC where VS Code and Claude Code are installed (Node 22+, Linux, Windows or macOS):</p>
        <pre className="out mono" data-testid="install-cmd">{CMD}</pre>
        <button className="block" onClick={copy}>{copied ? 'Copied' : 'Copy command'}</button>
        <ol className="small" style={{ paddingLeft: '1.2rem', margin: 0 }}>
          <li>The command checks your PC, installs a small background service, the VS Code companion extension and two Claude Code hooks (it shows you the change to <span className="mono">~/.claude/settings.json</span> first and keeps a backup).</li>
          <li>It prints a QR code. Scan it with your phone.</li>
          <li>Create a passkey with your fingerprint or face. There is no email and no password.</li>
          <li>Type <b>y</b> in the terminal when it shows the same 4-digit code as your phone. Done.</li>
        </ol>
      </section>

      <section className="stack">
        <h2>Free to run</h2>
        <p className="small">The relay runs on <b>your own PC</b> and is published to your phone with <b>Tailscale Serve</b> (free Personal plan, HTTPS, no domain, no open router ports). Your phone needs the free Tailscale app on the same account. <span className="mono">ccpocket doctor</span> checks all of it.</p>
      </section>

      <section className="stack" data-testid="privacy">
        <h2>Privacy and security</h2>
        <ul className="small" style={{ paddingLeft: '1.2rem', margin: 0 }}>
          <li><b>End-to-end encrypted.</b> Terminal text, prompts and git output are encrypted between your phone and your PC. The relay only forwards scrambled data and cannot read or forge it.</li>
          <li><b>The QR code carries your PC's key</b>, so the relay cannot swap in its own. Pairing always needs your explicit “y” on the PC.</li>
          <li><b>Locked by default.</b> Fingerprint/face to open, auto-lock after inactivity or when you leave the app, and a fresh check before push, pull and approving prompts.</li>
          <li><b>Your Claude login stays on your PC.</b> ccpocket just runs the real <span className="mono">claude</span> command; it never reads or sends your credentials.</li>
          <li><b>Honest limits.</b> The relay can see that your devices exist, message sizes and timing, and — unless you turn on generic text — project names in notification text. Revoke any phone from the PC or the app and it is cut off instantly.</li>
        </ul>
      </section>

      <section className="stack">
        <h2>Already have a pairing QR code?</h2>
        <p className="small dim">Scan it with your camera; it opens this site's pairing page. Already linked? <Link to="/app">Open the app</Link>.</p>
        <p className="small dim">Works on Android Chrome, and on iPhone Safari after “Add to Home Screen” (needed for notifications). Claude Code and VS Code only.</p>
      </section>
    </main>
  );
}
