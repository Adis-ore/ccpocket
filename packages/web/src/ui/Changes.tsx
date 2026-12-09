import { useCallback, useEffect, useState } from 'react';
import type { GitStatus } from '@ccpocket/shared';
import { IconBranch } from './icons';
import { newReqId, useStore } from '../lib/store';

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

  if (err) return <p className="dim" data-testid="git-error">{err}</p>;
  if (!g) return <p className="dim">Loading…</p>;
  return (
    <div className="stack">
      <div className="row between"><b data-testid="branch" className="row nowrap"><IconBranch /> {g.branch ?? '(detached)'}</b><span className="dim small">{g.ahead ? `↑${g.ahead} ` : ''}{g.behind ? `↓${g.behind}` : ''}</span></div>
      {g.branches.length > 1 && <select value={g.branch ?? ''} onChange={(e) => void run({ t: 'git.checkout', reqId: newReqId(), projectId, branch: e.target.value })} aria-label="Branch">{g.branches.map((b) => <option key={b}>{b}</option>)}</select>}
      <div>{g.files.length === 0 ? <p className="dim">No changes.</p> : g.files.map((f) => <div className="file" key={f.path}><b>{f.index === '?' ? '??' : `${f.index}${f.worktree}`.replace(/\./g, ' ')}</b><span>{f.path}</span></div>)}</div>
      {g.diffStat && <pre className="out">{g.diffStat}</pre>}
      <textarea placeholder="Commit message" value={msg} onChange={(e) => setMsg(e.target.value)} data-testid="commit-msg" />
      <div className="row">
        <button className="primary grow" disabled={busy || !msg.trim() || g.files.length === 0} onClick={() => void run({ t: 'git.commit', reqId: newReqId(), projectId, message: msg.trim(), addAll: true })} data-testid="commit">Commit</button>
        <button className="grow" disabled={busy} onClick={() => void run({ t: 'git.push', reqId: newReqId(), projectId })} data-testid="push">Push</button>
        <button className="grow" disabled={busy} onClick={() => void run({ t: 'git.pull', reqId: newReqId(), projectId })} data-testid="pull">Pull</button>
      </div>
      <button className="block" disabled={busy} onClick={() => void run({ t: 'git.ask', reqId: newReqId(), projectId })}>Ask Claude to commit and push</button>
      {out && <pre className="out" data-testid="git-out">{out}</pre>}
      {g.log.length > 0 && <><h2>Recent commits</h2>{g.log.map((c) => <div key={c.hash} className="small"><span className="mono dim">{c.hash}</span> {c.subject} <span className="dim">· {c.when}</span></div>)}</>}
    </div>
  );
}
