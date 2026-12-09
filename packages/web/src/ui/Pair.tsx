import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { startRegistration } from '@simplewebauthn/browser';
import { fingerprintCode, parsePairHash } from '@ccpocket/shared';
import { api } from '../lib/api';
import { commitIdentity, createPendingKeys } from '../lib/identity';
import { useStore } from '../lib/store';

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

  if (!link) return <main className="page"><h1>Invalid link</h1><p>Scan the QR code shown by <span className="mono">ccpocket pair</span> on your PC.</p></main>;
  return (
    <main className="page stack">
      <h1 style={{ fontSize: '1.6rem' }}>Link this phone</h1>
      {step === 'intro' && <>
        <p>You are linking this phone to <b>your PC</b> so you can watch and control Claude Code from here. Everything is end-to-end encrypted: the relay server only forwards scrambled data.</p>
        <p className="dim small">Next your phone asks for your fingerprint or face to create a passkey. The passkey is your account; there is no email or password.</p>
        <label className="small dim">Name for this phone</label>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} data-testid="phone-name" />
        <button className="primary block" onClick={go} disabled={busy} data-testid="create-passkey">Create passkey and link</button>
      </>}
      {step === 'wait' && <>
        <p>Check your PC terminal. It should ask: <b>Approve phone “{name}”?</b> Make sure it shows this code, then type <b>y</b>:</p>
        <div className="code" data-testid="approval-code">{code}</div>
        <p className="dim small">If the codes differ, do not approve.</p>
      </>}
      {step === 'done' && <p>Linked. Opening…</p>}
      {err && <p role="alert" style={{ color: 'var(--bad)' }} data-testid="pair-error">{err}</p>}
    </main>
  );
}
