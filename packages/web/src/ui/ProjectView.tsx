import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useStore } from '../lib/store';
import { ActivityTab } from './Activity';
import { ChangesTab } from './Changes';
import { TerminalTab } from './Terminal';

const TABS = ['terminal', 'changes', 'activity'] as const;
export function ProjectView() {
  const { id = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const project = useStore((s) => s.projects.find((p) => p.id === id));
  const tab = (TABS as readonly string[]).includes(sp.get('tab') ?? '') ? sp.get('tab')! : 'terminal';
  return (
    <main className="page">
      <div className="row between"><Link to="/app" className="btn" aria-label="Back">← Projects</Link>{project && <span className={`chip ${project.status}`}>{project.status === 'needs-you' ? 'needs you' : project.status}</span>}</div>
      <h1 style={{ marginTop: 10 }}>{project?.name ?? 'Project'}</h1>
      <div className="tabs" role="tablist">{TABS.map((t) => <button key={t} role="tab" className={tab === t ? 'on' : ''} onClick={() => setSp({ tab: t }, { replace: true })} data-testid={`tab-${t}`}>{t[0]!.toUpperCase() + t.slice(1)}</button>)}</div>
      {tab === 'terminal' && <TerminalTab projectId={id} shared={!!project?.sharedSession} />}
      {tab === 'changes' && <ChangesTab projectId={id} />}
      {tab === 'activity' && <ActivityTab projectId={id} />}
    </main>
  );
}
