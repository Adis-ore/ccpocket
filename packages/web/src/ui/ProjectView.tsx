import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useStore } from '../lib/store';
import { ActivityTab } from './Activity';
import { ChangesTab } from './Changes';
import { IconBack } from './icons';
import { TerminalTab } from './Terminal';

const TABS = ['terminal', 'changes', 'activity'] as const;
export function ProjectView() {
  const { id = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const project = useStore((s) => s.projects.find((p) => p.id === id));
  const tab = (TABS as readonly string[]).includes(sp.get('tab') ?? '') ? sp.get('tab')! : 'terminal';
  return (
    <main className="pv">
      <div className="pv-head">
        <Link to="/app" className="btn icon ghost" aria-label="Back to projects"><IconBack /></Link>
        <h1>{project?.name ?? 'Project'}</h1>
        {project && <span className={`chip ${project.status}`}>{project.status === 'needs-you' ? 'needs you' : project.status}</span>}
      </div>
      <div className="seg" role="tablist">{TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setSp({ tab: t }, { replace: true })} data-testid={`tab-${t}`}>{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
      {tab === 'terminal' ? <div className="pv-body term"><TerminalTab projectId={id} shared={!!project?.sharedSession} /></div>
        : <div className="pv-body">{tab === 'changes' ? <ChangesTab projectId={id} /> : <ActivityTab projectId={id} />}</div>}
    </main>
  );
}
