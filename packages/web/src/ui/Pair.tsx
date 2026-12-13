import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { startRegistration } from '@simplewebauthn/browser';
import { fingerprintCode, parsePairHash } from '@ccpocket/shared';
import { api } from '../lib/api';
import { commitIdentity, createPendingKeys } from '../lib/identity';
import { useStore } from '../lib/store';
import { IconAlert, IconCheck, IconFinger, Logo } from './icons';

const defaultName = () => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  const m = /Android[^;]*; ([^;)]+)/.exec(ua);
  return m?.[1]?.trim() || 'Phone';
};

export function Pair() {
  const link = parsePairHash(location.hash);
  const nav = useNavigate();
  const boot = useStore((s) => s.boot);
  const [name, setName] = useState(defaultName());
  const [step, setStep] = useState<'intro' | 'wait' | 'done'>('intro');
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { document.title = 'Link this phone — ccpocket'; }, []);

  const go = async () => {
    if (!link) return;
    setBusy(true); setErr('');
    try {
      const keys = await createPendingKeys();
      const o = await api<{ options: Parameters<typeof startRegistration>[0]['optionsJSON']; challengeId: string; agentName: string }>('/api/pair/options', 'POST', { code: link.code });
      const registration = await startRegistration({ optionsJSON: o.options });
      const done = await api<{ pairingId: string; claim: string; phoneId: string; agentId: string }>('/api/pair/complete', 'POST', {
        code: link.code, challengeId: o.challengeId, phoneName: name.trim() || 'Phone', phonePublicKey: keys.publicKey, registration,
      });
      // Both sides derive this from the agent key in the QR code and this phone's key; it must match the PC terminal.
      setCode(fingerprintCode(link.agentPublicKey, keys.publicKey));
      setStep('wait');
      for (let i = 0; i < 150; i++) {
        const s = await api<{ status: string }>('/api/pair/status', 'POST', { pairingId: done.pairingId, claim: done.claim });
        if (s.status === 'approved') {
          await commitIdentity(done.phoneId, { id: done.agentId, publicKey: link.agentPublicKey, name: o.agentName });
          setStep('done');
          // the passkey was just verified, so go straight in
          await boot(); await useStore.getState().unlocked(); nav('/app', { replace: true });
          return;
        }
        if (s.status === 'denied' || s.status === 'expired') throw new Error(s.status === 'denied' ? 'The PC denied this phone.' : 'The request timed out.');
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error('Timed out waiting for the PC.');
    } catch (e) {
      setStep('intro');
      setErr(e instanceof Error && e.name === 'NotAllowedError' ? 'Passkey creation was cancelled.' : e instanceof Error && e.name === 'InvalidStateError' ? 'This phone already has a passkey for this PC. Reload this page and try again.' : (e as Error).message);
    }
    setBusy(false);
  };

  const at = step === 'intro' ? 0 : step === 'wait' ? 1 : 2;
  if (!link) return <main className="page narrow center-col"><div className="tile big"><IconAlert /></div><h1>Invalid link</h1><p className="dim">Scan the QR code shown by <span className="mono">ccpocket pair</span> on your PC.</p></main>;
  return (
    <main className="page narrow stack">
      <div className="brand"><Logo size={30} /><span>ccpocket</span></div>
      <h1 className="display">Link this phone</h1>
      <ol className="steps" aria-label="Steps">
        {['Passkey', 'Confirm on PC', 'Done'].map((l, i) => <li key={l} className={i < at ? 'done' : i === at ? 'now' : ''}><span>{i < at ? <IconCheck /> : i + 1}</span>{l}</li>)}
      </ol>
      {step === 'intro' && <div className="card stack">
        <p>You are linking this phone to <b>your PC</b>, so you can watch and steer Claude Code from here. Everything is end-to-end encrypted: the relay only forwards scrambled data.</p>
        <p className="dim small">Next your phone asks for your fingerprint or face to make a passkey. The passkey is your account: no email, no password.</p>
        <label className="field"><span className="dim xs">Name for this phone</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} data-testid="phone-name" /></label>
        <button className="primary block lg" onClick={go} disabled={busy} data-testid="create-passkey"><IconFinger /> {busy ? 'Working…' : 'Create passkey and link'}</button>
      </div>}
      {step === 'wait' && <div className="card stack">
        <p>Look at your PC terminal. It asks: <b>Approve phone “{name}”?</b> Check it shows this code, then type <b>y</b>.</p>
        <div className="code" data-testid="approval-code">{code}</div>
        <p className="dim small center-text">If the codes differ, do not approve.</p>
      </div>}
      {step === 'done' && <div className="card center-col"><div className="tile big ok"><IconCheck /></div><p>Linked. Opening…</p></div>}
      {err && <p role="alert" className="err" data-testid="pair-error">{err}</p>}
    </main>
  );
}
