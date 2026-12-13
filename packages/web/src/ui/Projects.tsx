import { Link } from 'react-router-dom';
import { useStore, newReqId } from '../lib/store';
import type { ProjectInfo } from '@ccpocket/shared';
import { Plugins } from './Plugins';
import { IconBranch, IconChevron, IconClock, IconGear, IconLock, IconShield } from './icons';

const ORDER: Record<ProjectInfo['status'], number> = { 'needs-you': 0, working: 1, finished: 2, idle: 3, offline: 4 };
const LABEL: Record<ProjectInfo['status'], string> = { 'needs-you': 'needs you', working: 'working', finished: 'finished', idle: 'idle', offline: 'offline' };
export const ago = (t: number | null): string => {
  if (!t) return 'no activity yet';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return `${Math.floor(s / 86400)} d ago`;
};
const shortPath = (p: string) => { const parts = p.split(/[\\/]/).filter(Boolean); return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : p; };

export function Projects() {
  const { projects, recent, agentName, lock, send, toast } = useStore();
  const sorted = [...projects].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
  const add = async (path: string) => {
    const r = await useStore.getState().request({ t: 'project.add', reqId: newReqId(), path }).catch((e: Error) => ({ ok: false, error: e.message }));
    if (!r.ok) toast(r.error ?? 'Could not add', 'error');
  };
  void send;
  return (
    <main className="page">
      <div className="head">
        <div><h1>Projects</h1><div className="dim small">on {agentName}</div></div>
        <div className="row nowrap"><Link className="btn icon" to="/app/sharing" aria-label="Sharing and security" data-testid="sharing-link"><IconShield /></Link><Link className="btn icon" to="/app/settings" aria-label="Settings"><IconGear /></Link><button className="icon" onClick={lock} aria-label="Lock" data-testid="lock-now"><IconLock /></button></div>
      </div>
      <div className="stack">
        <Plugins />
        {sorted.length === 0 && <div className="card empty" data-testid="no-projects"><b>No projects yet</b><p className="small">Open a folder in VS Code on your PC, or add a recent one below.</p></div>}
        {sorted.map((p) => (
          <Link key={p.id} to={`/app/p/${p.id}`} className={`card proj ${p.status}`} data-testid="project-card">
            <div className="row between nowrap"><b style={{ fontSize: '1.05rem' }}>{p.name}</b><span className={`chip ${p.status}`} data-testid="status">{LABEL[p.status]}</span></div>
            <div className="dim small mono">{shortPath(p.path)}</div>
            {p.waiting && <div className="small waiting" data-testid="waiting"><IconClock /> {p.waiting.resetsAt ? `Usage limit · continues after ${new Date(p.waiting.resetsAt).toLocaleTimeString([], { weekday: new Date(p.waiting.resetsAt).toDateString() === new Date().toDateString() ? undefined : 'short', hour: 'numeric', minute: '2-digit' })}` : 'Usage limit · continues after the reset'}</div>}
            <div className="meta"><span>{ago(p.lastActivity)}</span>{p.branch && <span><IconBranch /> {p.branch}</span>}{p.changed ? <span>{p.changed} changed</span> : null}<span style={{ marginLeft: 'auto' }}><IconChevron /></span></div>
          </Link>
        ))}
        {recent.length > 0 && <>
          <h2>Recent projects</h2>
          {recent.map((r) => (
            <div key={r.path} className="card row between nowrap">
              <div className="grow"><b>{r.name}</b><div className="dim small mono">{shortPath(r.path)}</div><div className="dim small">{ago(r.lastActivity)}</div></div>
              <button onClick={() => void add(r.path)} data-testid="add-recent">Add</button>
            </div>
          ))}
        </>}
      </div>
    </main>
  );
}
