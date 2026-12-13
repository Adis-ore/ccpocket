import type { ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useStore } from '../lib/store';
import { ActivityTab } from './Activity';
import { ChangesTab } from './Changes';
import { IconBack, IconBranch, IconDiff, IconPulse, IconTerminal } from './icons';
import { TerminalTab } from './Terminal';

const TABS = ['terminal', 'changes', 'activity'] as const;
const TAB_ICON: Record<(typeof TABS)[number], ReactNode> = { terminal: <IconTerminal size={16} />, changes: <IconDiff size={16} />, activity: <IconPulse size={16} /> };
export function ProjectView() {
  const { id = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const project = useStore((s) => s.projects.find((p) => p.id === id));
  const tab = (TABS as readonly string[]).includes(sp.get('tab') ?? '') ? sp.get('tab')! : 'terminal';
  return (
    <main className="pv">
      <header className="pv-head">
        <Link to="/app" className="btn icon round ghost" aria-label="Back to projects"><IconBack /></Link>
        <div className="pv-title">
          <h1>{project?.name ?? 'Project'}</h1>
          {project && <div className="sub">
            <span className={`chip ${project.status}`}>{project.status === 'needs-you' ? 'needs you' : project.status}</span>
            {project.branch && <span className="dim xs row nowrap tight"><IconBranch /> {project.branch}</span>}
          </div>}
        </div>
      </header>
      <div className="seg" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setSp({ tab: t }, { replace: true })} data-testid={`tab-${t}`}>
            {TAB_ICON[t]}{t[0]!.toUpperCase() + t.slice(1)}
            {t === 'changes' && project?.changed ? <span className="count">{project.changed}</span> : null}
          </button>
        ))}
      </div>
      {tab === 'terminal' ? <div className="pv-body term"><TerminalTab projectId={id} shared={!!project?.sharedSession} /></div>
        : <div className="pv-body">{tab === 'changes' ? <ChangesTab projectId={id} /> : <ActivityTab projectId={id} />}</div>}
    </main>
  );
}
