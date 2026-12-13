import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useStore, newReqId } from '../lib/store';
import type { ProjectInfo } from '@ccpocket/shared';
import { Plugins } from './Plugins';
import { IconBranch, IconCheck, IconChevron, IconClock, IconFolder, IconGear, IconHand, IconLock, IconMoonZ, IconOff, IconPlus, IconPulse, IconShield } from './icons';
import { Logo } from './icons';

const ORDER: Record<ProjectInfo['status'], number> = { 'needs-you': 0, working: 1, finished: 2, idle: 3, offline: 4 };
const LABEL: Record<ProjectInfo['status'], string> = { 'needs-you': 'needs you', working: 'working', finished: 'finished', idle: 'idle', offline: 'offline' };
const ICON: Record<ProjectInfo['status'], ReactNode> = { 'needs-you': <IconHand />, working: <IconPulse />, finished: <IconCheck />, idle: <IconMoonZ />, offline: <IconOff /> };
export const ago = (t: number | null): string => {
  if (!t) return 'no activity yet';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return `${Math.floor(s / 86400)} d ago`;
};
const shortPath = (p: string) => { const parts = p.split(/[\\/]/).filter(Boolean); return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : p; };
const resetTime = (t: number) => new Date(t).toLocaleTimeString([], { weekday: new Date(t).toDateString() === new Date().toDateString() ? undefined : 'short', hour: 'numeric', minute: '2-digit' });

export function Projects() {
  const { projects, recent, agentName, lock, toast } = useStore();
  const online = useStore((s) => s.linkState.agentOnline && s.linkState.ws === 'open');
  const sorted = [...projects].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
  const needs = projects.filter((p) => p.status === 'needs-you').length;
  const working = projects.filter((p) => p.status === 'working').length;
  const add = async (path: string) => {
    const r = await useStore.getState().request({ t: 'project.add', reqId: newReqId(), path }).catch((e: Error) => ({ ok: false, error: e.message }));
    if (!r.ok) toast(r.error ?? 'Could not add', 'error');
  };
  return (
    <main className="page">
      <header className="topbar">
        <div className="brand"><Logo size={30} /><span>ccpocket</span></div>
        <nav className="tools">
          <Link className="btn icon round" to="/app/sharing" aria-label="Sharing and security" data-testid="sharing-link"><IconShield /></Link>
          <Link className="btn icon round" to="/app/settings" aria-label="Settings"><IconGear /></Link>
          <button className="icon round" onClick={lock} aria-label="Lock" data-testid="lock-now"><IconLock /></button>
        </nav>
      </header>

      <div className="hero">
        <h1>Projects</h1>
        <div className="host"><span className={`dot ${online ? 'on' : ''}`} />{online ? 'Connected to' : 'Reaching'} <b>{agentName || 'your PC'}</b></div>
        {(needs > 0 || working > 0) && (
          <div className="tally">
            {needs > 0 && <span className="pill needs-you"><IconHand /> {needs} need{needs === 1 ? 's' : ''} you</span>}
            {working > 0 && <span className="pill working"><IconPulse /> {working} working</span>}
          </div>
        )}
      </div>

      <div className="stack">
        <Plugins />
        {sorted.length === 0 && (
          <div className="card empty" data-testid="no-projects">
            <div className="tile big"><IconFolder /></div>
            <b>No projects yet</b>
            <p className="small dim">Open a folder in VS Code on your PC{recent.length ? ', or add a recent one below' : ''}.</p>
          </div>
        )}
        {sorted.map((p) => (
          <Link key={p.id} to={`/app/p/${p.id}`} className={`card proj ${p.status}`} data-testid="project-card">
            <span className={`tile ${p.status}`}>{ICON[p.status]}</span>
            <div className="proj-main">
              <div className="proj-top"><b className="name">{p.name}</b><span className={`chip ${p.status}`} data-testid="status">{LABEL[p.status]}</span></div>
              <div className="path mono">{shortPath(p.path)}</div>
              {p.waiting && <div className="waiting" data-testid="waiting"><IconClock /> {p.waiting.resetsAt ? `Usage limit · continues after ${resetTime(p.waiting.resetsAt)}` : 'Usage limit · continues after the reset'}</div>}
              <div className="meta">
                <span>{ago(p.lastActivity)}</span>
                {p.branch && <span><IconBranch /> {p.branch}</span>}
                {p.changed ? <span className="changed">{p.changed} changed</span> : null}
              </div>
            </div>
            <span className="go"><IconChevron /></span>
          </Link>
        ))}

        {recent.length > 0 && <>
          <h2>Recent on this PC</h2>
          <div className="group">
            {recent.map((r) => (
              <div key={r.path} className="item">
                <span className="tile sm"><IconFolder /></span>
                <div className="grow"><b className="ellipsis">{r.name}</b><div className="dim xs mono ellipsis">{shortPath(r.path)} · {ago(r.lastActivity)}</div></div>
                <button className="sm" onClick={() => void add(r.path)} data-testid="add-recent"><IconPlus size={16} /> Add</button>
              </div>
            ))}
          </div>
        </>}
      </div>
    </main>
  );
}
