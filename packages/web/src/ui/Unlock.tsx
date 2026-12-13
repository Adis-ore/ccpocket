import { useState } from 'react';
import { ApiError } from '../lib/api';
import { unlockWithPasskey, unlockWithPassword } from '../lib/auth';
import { storedPhoneId } from '../lib/identity';
import { useStore } from '../lib/store';
import { IconFinger, IconLock, Logo } from './icons';
import { Unreachable } from './Unreachable';

export function Unlock() {
  const unlocked = useStore((s) => s.unlocked);
  const [err, setErr] = useState('');
  const [offline, setOffline] = useState(false); // the PC could not be reached at all
  const [busy, setBusy] = useState(false);
  const [usePw, setUsePw] = useState(false);
  const [pw, setPw] = useState('');

  const fail = (e: unknown) => {
    const unreachable = e instanceof ApiError && e.status === 0;
    setOffline(unreachable);
    if (!unreachable) setErr(e instanceof Error && e.name === 'NotAllowedError' ? 'Cancelled.' : (e as Error).message);
  };
  const passkey = async () => {
    setBusy(true); setErr('');
    try { await unlockWithPasskey(); setOffline(false); await unlocked(); } catch (e) { fail(e); }
    setBusy(false);
  };
  const password = async () => {
    setBusy(true); setErr('');
    try { await unlockWithPassword(storedPhoneId() ?? '', pw); setPw(''); setOffline(false); await unlocked(); } catch (e) { fail(e); }
    setBusy(false);
  };
  return (
    <main className="lock" data-testid="locked">
      <div className="lock-mark"><Logo size={68} /><span className="lock-badge"><IconLock /></span></div>
      <h1>ccpocket is locked</h1>
      <p className="dim">Your projects stay hidden until you unlock.</p>
      <div className="lock-actions">
        <button className="primary block lg" onClick={passkey} disabled={busy} data-testid="unlock-passkey"><IconFinger /> {busy ? 'Checking…' : 'Unlock with fingerprint or face'}</button>
        {!usePw ? <button className="ghost block" onClick={() => setUsePw(true)}>Use password instead</button> : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void password(); }}>
            <input type="password" autoComplete="current-password" placeholder="Password" value={pw} onChange={(e) => setPw(e.target.value)} data-testid="pw" autoFocus />
            <button className="block" type="submit" disabled={busy || pw.length < 1}>Unlock with password</button>
          </form>
        )}
      </div>
      {offline && <Unreachable onRetry={() => void passkey()} />}
      {err && <p role="alert" className="err">{err}</p>}
    </main>
  );
}
