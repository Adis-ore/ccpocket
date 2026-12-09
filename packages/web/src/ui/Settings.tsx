import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { ensureStepUp } from '../lib/auth';
import { disablePush, enablePush, isIos, isStandalone, pushState } from '../lib/push';
import { useStore } from '../lib/store';

interface Phone { id: string; name: string; lastSeen: number | null; online: boolean; current: boolean }
export const applyTheme = (t: string) => document.documentElement.setAttribute('data-theme', t);
const get = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* */ } };

export function Settings() {
  const { toast, genericPush, send, lock } = useStore();
  const nav = useNavigate();
  const [phones, setPhones] = useState<Phone[]>([]);
  const [hasPw, setHasPw] = useState(false);
  const [pw, setPw] = useState('');
  const [perm, setPerm] = useState(pushState());
  const [autolock, setAutolock] = useState(get('ccp.autolock', '120000'));
  const [theme, setTheme] = useState(get('ccp.theme', 'dark'));

  const load = useCallback(async () => {
    try { setPhones((await api<{ phones: Phone[] }>('/api/devices')).phones); setHasPw((await api<{ hasPassword: boolean }>('/api/me')).hasPassword); } catch (e) { toast((e as Error).message, 'error'); }
  }, [toast]);
  useEffect(() => { void load(); }, [load]);

  const revoke = async (p: Phone) => {
    if (!window.confirm(`Revoke “${p.name}”? It will be locked out immediately.`)) return;
    try { await ensureStepUp(); await api(`/api/devices/${p.id}`, 'DELETE'); toast('Revoked.'); if (!p.current) void load(); } catch (e) { toast((e as Error).message, 'error'); }
  };
  const setPassword = async () => {
    try { await ensureStepUp(); await api('/api/auth/password/set', 'POST', { password: pw }); setPw(''); setHasPw(true); toast('Password saved.'); } catch (e) { toast((e as Error).message, 'error'); }
  };
  const origin = location.origin;
  return (
    <main className="page stack">
      <div className="row between"><Link to="/app" className="btn">← Projects</Link><button onClick={lock}>Lock</button></div>
      <h1>Settings</h1>

      <h2>Paired phones</h2>
      {phones.map((p) => (
        <div className="card row between" key={p.id} data-testid="phone-row">
          <div className="grow"><b>{p.name}</b>{p.current ? ' (this phone)' : ''}<div className="dim small">{p.online ? 'online' : p.lastSeen ? `last seen ${new Date(p.lastSeen).toLocaleString()}` : 'never seen'}</div></div>
          <button className="danger" onClick={() => void revoke(p)} data-testid="revoke">Revoke</button>
        </div>
      ))}
      <p className="dim small">To add another phone run <span className="mono">ccpocket pair</span> on your PC.</p>

      <h2>Notifications</h2>
      {isIos() && !isStandalone() && <p className="small" style={{ color: 'var(--warn)' }}>On iPhone: tap Share → “Add to Home Screen”, open ccpocket from the Home Screen, then enable notifications here.</p>}
      <div className="row">
        <button className="primary" disabled={perm === 'unsupported'} onClick={async () => { try { await enablePush(); toast('Notifications on.'); } catch (e) { toast((e as Error).message, 'error'); } setPerm(pushState()); }} data-testid="enable-push">Enable notifications</button>
        <button onClick={async () => { try { await disablePush(); toast('Notifications off.'); } catch (e) { toast((e as Error).message, 'error'); } setPerm(pushState()); }}>Turn off</button>
      </div>
      <p className="dim small">Permission: {perm}</p>
      <label className="row"><input type="checkbox" style={{ width: 22, minHeight: 22 }} checked={genericPush} onChange={(e) => { useStore.setState({ genericPush: e.target.checked }); void send({ t: 'settings.set', genericPush: e.target.checked }); }} /> <span>Generic notification text (“Claude finished in a project”) — hides project names from the relay</span></label>

      <h2>Security</h2>
      <label className="small dim">Auto-lock after</label>
      <select value={autolock} onChange={(e) => { setAutolock(e.target.value); put('ccp.autolock', e.target.value); }} data-testid="autolock">
        <option value="30000">30 seconds</option><option value="120000">2 minutes</option><option value="300000">5 minutes</option><option value="900000">15 minutes</option>
      </select>
      <label className="small dim">{hasPw ? 'Change fallback password' : 'Add a fallback password (min. 10 characters)'}</label>
      <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="New password" />
      <button disabled={pw.length < 10} onClick={() => void setPassword()}>Save password</button>
      <p className="dim small">The password is only a fallback for unlocking. It can never be used to link a new phone.</p>

      <h2>Appearance</h2>
      <select value={theme} onChange={(e) => { setTheme(e.target.value); put('ccp.theme', e.target.value); applyTheme(e.target.value); }}><option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option></select>

      <h2>Relay</h2>
      <p className="small">This app talks to <span className="mono">{origin}</span>. Self-hosting? Run <span className="mono">ccpocket init --relay {origin}</span> on your PC.</p>
      <button className="danger" onClick={async () => { await api('/api/auth/logout', 'POST', {}).catch(() => undefined); lock(); nav('/app'); }}>Sign out of this session</button>
    </main>
  );
}
