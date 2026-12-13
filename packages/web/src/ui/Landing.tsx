import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import brand from '../../../../ccpocket.config.json';
import { looksPaired } from '../lib/identity';
import { IconBell, IconCheck, IconCopy, IconDiff, IconFinger, IconGlobe, IconLock, IconShield, IconTerminal, Logo } from './icons';

const CMD = `npx ${brand.npmPackage}@latest init`;

export function Landing() {
  const [copied, setCopied] = useState(false);
  if (looksPaired()) return <Navigate to="/app" replace />;
  const copy = async () => { try { await navigator.clipboard.writeText(CMD); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked: the text is selectable */ } };
  return (
    <main className="page stack landing" data-testid="landing">
      <header className="hero-landing">
        <div className="brand"><Logo size={34} /><span>ccpocket</span></div>
        <h1 className="display">Your Claude Code projects, in your pocket.</h1>
        <p className="lead">Watch every VS Code project on your PC, answer Claude's questions, review changes, commit and push, and get a notification the moment Claude finishes.</p>
      </header>

      <section className="card stack">
        <h2 className="flat">Set it up in one command</h2>
        <p className="small dim">On the PC where VS Code and Claude Code are installed (Node 22+; Linux, Windows or macOS):</p>
        <div className="cmd">
          <pre className="mono" data-testid="install-cmd">{CMD}</pre>
          <button className="icon" onClick={copy} aria-label="Copy command">{copied ? <IconCheck /> : <IconCopy />}</button>
        </div>
        <ol className="numbered small">
          <li>It checks your PC and installs a small background service, the VS Code companion extension and two Claude Code hooks. It shows you the change to <span className="mono">~/.claude/settings.json</span> first and keeps a backup.</li>
          <li>It prints a QR code. Scan it with your phone.</li>
          <li>Make a passkey with your fingerprint or face. No email, no password.</li>
          <li>Type <b>y</b> on the PC when it shows the same 4-digit code as your phone. Done.</li>
        </ol>
      </section>

      <section className="features">
        <div className="feature"><span className="tile"><IconTerminal /></span><div><b>The real terminal</b><p className="small dim">Read Claude's output live and type back, with keys for Esc, arrows and quick answers.</p></div></div>
        <div className="feature"><span className="tile"><IconBell /></span><div><b>Know when it's your turn</b><p className="small dim">A notification when Claude finishes or needs you, even with the app closed.</p></div></div>
        <div className="feature"><span className="tile"><IconDiff /></span><div><b>Changes and git</b><p className="small dim">See what changed, commit, push and pull from the couch.</p></div></div>
        <div className="feature"><span className="tile"><IconGlobe /></span><div><b>Free to run</b><p className="small dim">The relay runs on <b>your own PC</b> and reaches your phone through free Tailscale. No domain, no open ports. <span className="mono">ccpocket doctor</span> checks it all.</p></div></div>
      </section>

      <section className="card stack" data-testid="privacy">
        <div className="row nowrap"><span className="tile"><IconShield /></span><h2 className="flat">Privacy and security</h2></div>
        <ul className="checks small">
          <li><b>End-to-end encrypted.</b> Terminal text, prompts and git output are encrypted between your phone and your PC. The relay only forwards scrambled data and cannot read or forge it.</li>
          <li><b>The QR code carries your PC's key</b>, so the relay cannot swap in its own. Pairing always needs your “y” on the PC.</li>
          <li><b>Locked by default.</b> Fingerprint or face to open, auto-lock when idle or in the background, and a fresh check before push, pull and approving prompts.</li>
          <li><b>Your Claude login stays on your PC.</b> ccpocket runs the real <span className="mono">claude</span> command and never reads or sends your credentials.</li>
          <li><b>Honest limits.</b> The relay can see that your devices exist, message sizes and timing, and (unless you turn on generic text) project names in notification text. Revoke any phone and it is cut off at once.</li>
        </ul>
      </section>

      <section className="card stack">
        <div className="row nowrap"><span className="tile"><IconFinger /></span><h2 className="flat">Already have a pairing QR code?</h2></div>
        <p className="small dim">Scan it with your camera; it opens this site's pairing page. Already linked? <Link to="/app">Open the app</Link>.</p>
        <p className="xs dim"><IconLock /> Works on Android Chrome, and on iPhone Safari after “Add to Home Screen” (needed for notifications). Claude Code and VS Code only.</p>
      </section>
    </main>
  );
}
