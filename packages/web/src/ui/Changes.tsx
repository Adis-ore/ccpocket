import { useCallback, useEffect, useState } from 'react';
import type { GitStatus } from '@ccpocket/shared';
import { IconArrowDown, IconBranch, IconCheck, IconCommit, IconDiff, IconSpark, IconUp } from './icons';
import { newReqId, useStore } from '../lib/store';

type GitFile = GitStatus['files'][number];
/** Two-letter git code, and a word for it. */
const code = (f: GitFile) => (f.index === '?' ? '??' : `${f.index}${f.worktree}`.replace(/\./g, ' '));
const kind = (f: GitFile) => { const c = code(f); return c === '??' || c.includes('A') ? 'add' : c.includes('D') ? 'del' : c.includes('R') ? 'ren' : 'mod'; };
const WORD = { add: 'new', del: 'deleted', ren: 'renamed', mod: 'changed' } as const;

export function ChangesTab({ projectId }: { projectId: string }) {
  const request = useStore((s) => s.request);
  const [g, setG] = useState<GitStatus | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { const r = await request({ t: 'git.status', reqId: newReqId(), projectId }); if (r.ok && r.git) { setG(r.git); setErr(''); } else setErr(r.error ?? 'Not a git repository'); }
    catch (e) { setErr((e as Error).message); }
  }, [projectId, request]);
  useEffect(() => { void load(); }, [load]);

  const run = async (m: Parameters<typeof request>[0]) => {
    setBusy(true); setOut('');
    try { const r = await request(m); setOut(r.text || r.error || (r.ok ? 'Done.' : 'Failed.')); if (r.ok) setMsg(''); }
    catch (e) { setOut((e as Error).message); }
    setBusy(false); void load();
  };

  if (err) return <div className="empty" data-testid="git-error"><div className="tile big"><IconDiff /></div><b>No git here</b><p className="small dim">{err}</p></div>;
  if (!g) return <div className="loading"><span className="spin" /> Loading changes…</div>;
  return (
    <div className="stack">
      <div className="card branch">
        <span className="tile"><IconBranch /></span>
        <div className="grow">
          <div className="dim xs">Branch</div>
          <b data-testid="branch" className="ellipsis">{g.branch ?? '(detached)'}</b>
        </div>
        {(g.ahead > 0 || g.behind > 0) ? <div className="row nowrap tight">
          {g.ahead > 0 && <span className="pill" title="commits to push"><IconUp /> {g.ahead}</span>}
          {g.behind > 0 && <span className="pill" title="commits to pull"><IconArrowDown /> {g.behind}</span>}
        </div> : <span className="pill ok"><IconCheck /> in sync</span>}
      </div>
      {g.branches.length > 1 && <select value={g.branch ?? ''} onChange={(e) => void run({ t: 'git.checkout', reqId: newReqId(), projectId, branch: e.target.value })} aria-label="Branch">{g.branches.map((b) => <option key={b}>{b}</option>)}</select>}

      <h2>Changed files {g.files.length > 0 && <span className="count">{g.files.length}</span>}</h2>
      {g.files.length === 0 ? <p className="dim small">No changes. The working tree is clean.</p> : (
        <div className="group files">
          {g.files.map((f) => <div className="file" key={f.path}><span className={`st ${kind(f)}`} title={WORD[kind(f)]}>{code(f)}</span><span className="mono">{f.path}</span></div>)}
        </div>
      )}
      {g.diffStat && <pre className="out">{g.diffStat}</pre>}

      <div className="card commit">
        <textarea placeholder="Commit message" value={msg} onChange={(e) => setMsg(e.target.value)} data-testid="commit-msg" />
        <button className="primary block" disabled={busy || !msg.trim() || g.files.length === 0} onClick={() => void run({ t: 'git.commit', reqId: newReqId(), projectId, message: msg.trim(), addAll: true })} data-testid="commit"><IconCommit /> Commit all</button>
        <div className="row nowrap">
          <button className="grow" disabled={busy} onClick={() => void run({ t: 'git.push', reqId: newReqId(), projectId })} data-testid="push"><IconUp /> Push</button>
          <button className="grow" disabled={busy} onClick={() => void run({ t: 'git.pull', reqId: newReqId(), projectId })} data-testid="pull"><IconArrowDown /> Pull</button>
        </div>
      </div>
      <button className="block soft" disabled={busy} onClick={() => void run({ t: 'git.ask', reqId: newReqId(), projectId })}><IconSpark /> Ask Claude to commit and push</button>
      {busy && <div className="loading"><span className="spin" /> Working…</div>}
      {out && <pre className="out" data-testid="git-out">{out}</pre>}

      {g.log.length > 0 && <>
        <h2>Recent commits</h2>
        <div className="group commits">
          {g.log.map((c) => <div key={c.hash} className="commit-row"><span className="mono hash">{c.hash}</span><span className="grow">{c.subject}</span><span className="dim xs nowrap-text">{c.when}</span></div>)}
        </div>
      </>}
    </div>
  );
}
