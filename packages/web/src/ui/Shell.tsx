import { useEffect } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useStore } from '../lib/store';
import { Unlock } from './Unlock';
import { Unreachable } from './Unreachable';
import { IconBell, IconChevron, IconUsers } from './icons';

export const autoLockMs = (): number => { try { return Number(localStorage.getItem('ccp.autolock') ?? 120_000); } catch { return 120_000; } };

function ConnectionBar() {
  const { linkState: s, link } = useStore();
  if (s.ws !== 'open') {
    // Several seconds without getting through: the phone can't reach the PC at all, so say why and offer the fix.
    if (s.downSince !== null && Date.now() - s.downSince > 8000) return <Unreachable onRetry={() => link?.retry()} />;
    return <div className="bar warn" role="status" data-testid="conn"><span className="spin" /> Reconnecting…</div>;
  }
  if (!s.agentOnline) {
    // The relay answers (so the PC is reachable) but ccpocket's agent on it does not.
    const long = s.offlineSince && Date.now() - s.offlineSince > 40_000;
    return <div className={`bar ${long ? 'bad' : 'warn'}`} role="status" data-testid="conn">{long ? 'ccpocket on your PC is not answering. Check the PC is awake, or run: ccpocket restart' : 'Connecting to your PC…'}</div>;
  }
  return null;
}

export function Shell() {
  const phase = useStore((s) => s.phase);
  const { boot, lock, toasts, banner, setBanner, joins } = useStore();
  const nav = useNavigate();
  const where = useLocation();

  useEffect(() => { void boot(); }, [boot]);
  useEffect(() => { if (phase === 'unpaired') nav('/', { replace: true }); }, [phase, nav]);

  // Re-render every 5 s so the "PC offline" label can appear after 40 s without other events.
  useEffect(() => { const t = setInterval(() => useStore.setState((s) => ({ linkState: { ...s.linkState } })), 5000); return () => clearInterval(t); }, []);

  // Auto-lock after the chosen idle time. Time spent in the background counts too: browsers pause timers
  // while the app is hidden, so on return we compare against the last activity instead of trusting the timer.
  useEffect(() => {
    if (phase !== 'ready') return;
    let last = Date.now();
    let t = window.setTimeout(lock, autoLockMs());
    const arm = () => { clearTimeout(t); t = window.setTimeout(lock, Math.max(0, autoLockMs() - (Date.now() - last))); };
    const touch = () => { last = Date.now(); arm(); };
    const visible = () => { if (document.visibilityState === 'visible') { if (Date.now() - last >= autoLockMs()) lock(); else arm(); } };
    const evs = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const;
    evs.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    document.addEventListener('visibilitychange', visible);
    return () => { clearTimeout(t); evs.forEach((e) => window.removeEventListener(e, touch)); document.removeEventListener('visibilitychange', visible); };
  }, [phase, lock]);

  if (phase === 'boot' || phase === 'unpaired') return null;
  if (phase === 'locked') return <Unlock />;
  return (
    <div className="app">
      <ConnectionBar />
      {joins.length > 0 && !where.pathname.startsWith('/app/sharing') && <Link className="bar join" to="/app/sharing" data-testid="join-bar"><IconUsers /> <span><b>{joins[0]!.guest}</b> asks to join {joins[0]!.projectName}. Tap to answer.</span></Link>}
      {banner && <Link className="banner" to={`/app/p/${banner.projectId}?tab=terminal`} onClick={() => setBanner(null)} data-testid="banner"><span className="tile sm"><IconBell /></span><span className="grow">{banner.text}</span><IconChevron /></Link>}
      <div className="app-main"><Outlet /></div>
      <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
    </div>
  );
}
