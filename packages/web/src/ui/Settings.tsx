import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { ensureStepUp } from '../lib/auth';
import { disablePush, enablePush, isIos, isStandalone, pushState } from '../lib/push';
import { useStore } from '../lib/store';
import { IconBack, IconBell, IconClock, IconGlobe, IconKey, IconLock, IconLogout, IconMoon, IconPhone, IconResume, IconShield, IconType } from './icons';

interface Phone { id: string; name: string; lastSeen: number | null; online: boolean; current: boolean }
export const applyTheme = (t: string) => document.documentElement.setAttribute('data-theme', t);
const get = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* */ } };
const PERM: Record<string, string> = { granted: 'On', denied: 'Blocked in browser settings', default: 'Off', unsupported: 'Not supported here' };

export function Settings() {
  const { toast, genericPush, autoContinue, send, lock } = useStore();
  const nav = useNavigate();
  const [phones, setPhones] = useState<Phone[]>([]);
  const [hasPw, setHasPw] = useState(false);
  const [pw, setPw] = useState('');
  const [perm, setPerm] = useState(pushState());
  const [autolock, setAutolock] = useState(get('ccp.autolock', '120000'));
  const [font, setFont] = useState(get('ccp.termfont', '13'));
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
  const fontBy = (d: number) => { const v = String(Math.min(22, Math.max(10, Number(font) + d))); setFont(v); put('ccp.termfont', v); };
  const origin = location.origin;
  return (
    <main className="page">
      <header className="topbar">
        <Link to="/app" className="btn icon round ghost" aria-label="Back to projects"><IconBack /></Link>
        <h1 className="grow">Settings</h1>
        <button className="icon round" onClick={lock} aria-label="Lock"><IconLock /></button>
      </header>

      <h2>Paired phones</h2>
      <div className="group">
        {phones.map((p) => (
          <div className="item" key={p.id} data-testid="phone-row">
            <span className="tile sm"><IconPhone /></span>
            <div className="grow">
              <b>{p.name}</b>{p.current && <span className="tag">this phone</span>}
              <div className="dim xs"><span className={`dot ${p.online ? 'on' : ''}`} />{p.online ? 'online' : p.lastSeen ? `last seen ${new Date(p.lastSeen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : 'never seen'}</div>
            </div>
            <button className="danger sm" onClick={() => void revoke(p)} data-testid="revoke">Revoke</button>
          </div>
        ))}
        <div className="hint">To link another phone, run <span className="mono">ccpocket pair</span> on your PC.</div>
      </div>

      <h2>Notifications</h2>
      <div className="group">
        {isIos() && !isStandalone() && <div className="hint warnish">On iPhone: tap Share → “Add to Home Screen”, open ccpocket from the Home Screen, then turn notifications on here.</div>}
        <div className="item">
          <span className="tile sm"><IconBell /></span>
          <div className="grow"><b>Push notifications</b><div className="dim xs">{PERM[perm] ?? perm}</div></div>
          {perm === 'granted'
            ? <button className="sm" onClick={async () => { try { await disablePush(); toast('Notifications off.'); } catch (e) { toast((e as Error).message, 'error'); } setPerm(pushState()); }}>Turn off</button>
            : null}
          <button className={`sm ${perm === 'granted' ? 'ghost' : 'primary'}`} disabled={perm === 'unsupported'} onClick={async () => { try { await enablePush(); toast('Notifications on.'); } catch (e) { toast((e as Error).message, 'error'); } setPerm(pushState()); }} data-testid="enable-push">{perm === 'granted' ? 'Re-enable' : 'Enable'}</button>
        </div>
        <label className="item switch">
          <span className="tile sm"><IconShield /></span>
          <span className="grow"><b>Generic notification text</b><span className="dim xs block">“Claude finished in a project”: hides project names from the relay</span></span>
          <input type="checkbox" checked={genericPush} onChange={(e) => { useStore.setState({ genericPush: e.target.checked }); void send({ t: 'settings.set', genericPush: e.target.checked }); }} />
        </label>
        <label className="item switch">
          <span className="tile sm"><IconResume /></span>
          <span className="grow"><b>Continue after usage limits</b><span className="dim xs block">If Claude hasn't continued 10 minutes after a usage limit resets, ccpocket types “continue” in sessions it runs (at most 3 times). You get a notification either way.</span></span>
          <input type="checkbox" checked={autoContinue} onChange={(e) => { useStore.setState({ autoContinue: e.target.checked }); void send({ t: 'settings.set', autoContinue: e.target.checked }); }} data-testid="auto-continue" />
        </label>
      </div>

      <h2>Security</h2>
      <div className="group">
        <div className="item">
          <span className="tile sm"><IconClock /></span>
          <label className="grow" htmlFor="autolock"><b>Auto-lock</b><span className="dim xs block">Locks after this long without a touch</span></label>
          <select id="autolock" className="compact" value={autolock} onChange={(e) => { setAutolock(e.target.value); put('ccp.autolock', e.target.value); }} data-testid="autolock">
            <option value="30000">30 seconds</option><option value="120000">2 minutes</option><option value="300000">5 minutes</option><option value="900000">15 minutes</option>
          </select>
        </div>
        <div className="item col">
          <div className="row nowrap"><span className="tile sm"><IconKey /></span><div className="grow"><b>{hasPw ? 'Change fallback password' : 'Fallback password'}</b><span className="dim xs block">Only for unlocking when the fingerprint fails. It can never link a new phone. At least 10 characters.</span></div></div>
          <div className="row nowrap">
            <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="New password" aria-label="New password" />
            <button disabled={pw.length < 10} onClick={() => void setPassword()}>Save</button>
          </div>
        </div>
      </div>

      <h2>Look</h2>
      <div className="group">
        <div className="item">
          <span className="tile sm"><IconMoon /></span>
          <label className="grow" htmlFor="theme"><b>Theme</b></label>
          <select id="theme" className="compact" value={theme} onChange={(e) => { setTheme(e.target.value); put('ccp.theme', e.target.value); applyTheme(e.target.value); }}><option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option></select>
        </div>
        <div className="item col">
          <div className="row nowrap"><span className="tile sm"><IconType /></span><div className="grow"><b>Terminal text size</b><span className="dim xs block">Applies the next time you open a project</span></div></div>
          <div className="stepper">
            <button className="icon" aria-label="Smaller" onClick={() => fontBy(-1)}>A−</button>
            <div className="sample mono" style={{ fontSize: `${font}px` }}>&gt; your prompt, {font}px</div>
            <button className="icon" aria-label="Larger" onClick={() => fontBy(1)}>A+</button>
          </div>
        </div>
      </div>

      <h2>Relay</h2>
      <div className="group">
        <div className="item">
          <span className="tile sm"><IconGlobe /></span>
          <div className="grow"><b className="mono ellipsis block">{origin}</b><span className="dim xs block">Self-hosting? Run <span className="mono">ccpocket init --relay {origin}</span> on your PC.</span></div>
        </div>
      </div>

      <button className="danger block signout" onClick={async () => { await api('/api/auth/logout', 'POST', {}).catch(() => undefined); lock(); nav('/app'); }}><IconLogout /> Sign out of this session</button>
    </main>
  );
}
