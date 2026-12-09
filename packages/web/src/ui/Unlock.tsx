import { useState } from 'react';
import { unlockWithPasskey, unlockWithPassword } from '../lib/auth';
import { storedPhoneId } from '../lib/identity';
import { useStore } from '../lib/store';
import { IconLock } from './icons';

export function Unlock() {
  const unlocked = useStore((s) => s.unlocked);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [usePw, setUsePw] = useState(false);
  const [pw, setPw] = useState('');

  const passkey = async () => {
    setBusy(true); setErr('');
    try { await unlockWithPasskey(); await unlocked(); } catch (e) { setErr(e instanceof Error && e.name === 'NotAllowedError' ? 'Cancelled.' : (e as Error).message); }
    setBusy(false);
  };
  const password = async () => {
    setBusy(true); setErr('');
    try { await unlockWithPassword(storedPhoneId() ?? '', pw); setPw(''); await unlocked(); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return (
    <main className="lock" data-testid="locked">
      <div className="badge"><IconLock /></div>
      <h1>ccpocket is locked</h1>
      <p className="dim">Your projects are hidden until you unlock.</p>
      <button className="primary block" onClick={passkey} disabled={busy} data-testid="unlock-passkey">Unlock with fingerprint or face</button>
      {!usePw ? <button className="block" onClick={() => setUsePw(true)}>Use password</button> : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void password(); }}>
          <input type="password" autoComplete="current-password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} data-testid="pw" />
          <button className="block" type="submit" disabled={busy || pw.length < 1}>Unlock with password</button>
        </form>
      )}
      {err && <p role="alert" style={{ color: 'var(--bad)' }}>{err}</p>}
    </main>
  );
}
