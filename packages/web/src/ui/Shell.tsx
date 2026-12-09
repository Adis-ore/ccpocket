import { useEffect } from 'react';
import { Link, Outlet, useNavigate } from 'react-router-dom';
import { useStore } from '../lib/store';
import { Unlock } from './Unlock';

export const autoLockMs = (): number => { try { return Number(localStorage.getItem('ccp.autolock') ?? 120_000); } catch { return 120_000; } };

function ConnectionBar() {
  const { linkState: s } = useStore();
  if (s.ws !== 'open') return <div className="bar warn" role="status" data-testid="conn">Reconnecting…</div>;
  if (!s.agentOnline) {
    const long = s.offlineSince && Date.now() - s.offlineSince > 40_000;
    return <div className={`bar ${long ? 'bad' : 'warn'}`} role="status" data-testid="conn">{long ? 'PC offline — check that it is on and awake' : 'Connecting to your PC…'}</div>;
  }
  return null;
}

export function Shell() {
  const phase = useStore((s) => s.phase);
  const { boot, lock, toasts, banner, setBanner } = useStore();
  const nav = useNavigate();

  useEffect(() => { void boot(); }, [boot]);
  useEffect(() => { if (phase === 'unpaired') nav('/', { replace: true }); }, [phase, nav]);

  // Re-render every 5 s so the "PC offline" label can appear after 40 s without other events.
  useEffect(() => { const t = setInterval(() => useStore.setState((s) => ({ linkState: { ...s.linkState } })), 5000); return () => clearInterval(t); }, []);

  // Auto-lock: inactivity, and whenever the app goes to the background.
  useEffect(() => {
    if (phase !== 'ready') return;
    let t = window.setTimeout(lock, autoLockMs());
    const reset = () => { clearTimeout(t); t = window.setTimeout(lock, autoLockMs()); };
    const hidden = () => { if (document.visibilityState === 'hidden') lock(); };
    const evs = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const;
    evs.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    document.addEventListener('visibilitychange', hidden);
    return () => { clearTimeout(t); evs.forEach((e) => window.removeEventListener(e, reset)); document.removeEventListener('visibilitychange', hidden); };
  }, [phase, lock]);

  if (phase === 'boot' || phase === 'unpaired') return null;
  if (phase === 'locked') return <Unlock />;
  return (
    <div className="app">
      <ConnectionBar />
      {banner && <Link className="banner" to={`/app/p/${banner.projectId}?tab=terminal`} onClick={() => setBanner(null)} data-testid="banner">{banner.text}</Link>}
      <div className="app-main"><Outlet /></div>
      <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    </div>
  );
}
