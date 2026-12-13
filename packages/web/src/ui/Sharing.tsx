import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { JoinRequest, PhoneMsg, ShareInfo, ShareMode } from '@ccpocket/shared';
import { newReqId, useStore } from '../lib/store';
import { IconBack } from './icons';

const ROLE: Record<ShareMode, string> = { 'read-only': 'can look', edit: 'can edit', 'edit+run': 'can edit and run (sandbox)' };
const left = (t: number) => { const m = Math.max(0, Math.ceil((t - Date.now()) / 60_000)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min left` : `${m} min left`; };

type Result = { ok: boolean; error?: string; text?: string };

/** Guest shares (started with `ccpocket share` on the PC), join requests, security alerts and the panic button. */
export function Sharing() {
  const { shares, shareEvents, joins, alerts, toast } = useStore();
  const [busy, setBusy] = useState('');
  const [panicArmed, setPanicArmed] = useState(false);

  useEffect(() => {
    // the answers ('shares', 'alerts') land in the store
    const { send } = useStore.getState();
    void send({ t: 'shares.list', reqId: newReqId() });
    void send({ t: 'alerts.list', reqId: newReqId() });
  }, []);
  useEffect(() => { if (!panicArmed) return; const t = setTimeout(() => setPanicArmed(false), 8000); return () => clearTimeout(t); }, [panicArmed]);

  const run = async (key: string, m: PhoneMsg & { reqId: string }, ok?: string) => {
    setBusy(key);
    try {
      const r: Result = await useStore.getState().request(m);
      if (!r.ok) toast(r.error ?? 'That did not work.', 'error'); else if (ok || r.text) toast(r.text ?? ok ?? '');
    } catch (e) { toast((e as Error).message, 'error'); }
    setBusy('');
  };
  const decide = (j: JoinRequest, approve: boolean) => void run(`j${j.joinId}`, { t: 'share.decide', reqId: newReqId(), shareId: j.shareId, joinId: j.joinId, approve }, approve ? `${j.guest} is in.` : `${j.guest} was not let in.`);
  const end = (s: ShareInfo) => { if (window.confirm(`End the share with ${s.guest} now? They are cut off at once; their changes wait for your review.`)) void run(`e${s.id}`, { t: 'share.end', reqId: newReqId(), shareId: s.id }, 'Share ended.'); };
  const role = (s: ShareInfo, mode: ShareMode) => void run(`r${s.id}`, { t: 'share.role', reqId: newReqId(), shareId: s.id, mode }, `${s.guest} ${ROLE[mode]} now.`);
  const panic = () => {
    if (!panicArmed) { setPanicArmed(true); return; }
    setPanicArmed(false);
    void run('panic', { t: 'panic', reqId: newReqId() });
  };

  const active = shares.filter((s) => s.state === 'active');
  const past = shares.filter((s) => s.state !== 'active').slice(-5).reverse();

  return (
    <main className="page">
      <div className="head"><Link to="/app" className="btn icon ghost" aria-label="Back to projects"><IconBack /></Link><h1 className="grow">Sharing &amp; security</h1></div>

      {joins.length > 0 && <>
        <h2>Asking to join</h2>
        <div className="group" data-testid="joins">
          {joins.map((j) => (
            <div key={j.joinId} className="stack">
              <div><b>{j.guest}</b> wants to join <b>{j.projectName}</b><div className="dim small">as {j.mode} · {ROLE[j.mode]}. Only say yes if you sent them the invite just now.</div></div>
              <div className="row nowrap">
                <button className="primary grow" disabled={!!busy} onClick={() => decide(j, true)} data-testid="allow">Allow</button>
                <button className="grow" disabled={!!busy} onClick={() => decide(j, false)}>Deny</button>
              </div>
            </div>
          ))}
        </div>
      </>}

      <h2>Shared now</h2>
      {active.length === 0 ? <p className="dim small">Nothing is shared. Start a share on your PC with <span className="mono">ccpocket share</span>.</p> : (
        <div className="group" data-testid="shares">
          {active.map((s) => (
            <div key={s.id} className="stack">
              <div className="row between nowrap"><div className="grow"><b>{s.projectName}</b> with <b>{s.guest}</b><div className="dim small">{s.joined ? (s.online ? 'in the project' : 'joined') : 'not joined yet'} · {left(s.expiresAt)}</div></div></div>
              <div className="row nowrap">
                <select className="grow" value={s.mode} disabled={!!busy} onChange={(e) => role(s, e.target.value as ShareMode)} aria-label={`What ${s.guest} may do`}>
                  {(['read-only', 'edit', 'edit+run'] as const).map((m) => <option key={m} value={m}>{m} · {ROLE[m]}</option>)}
                </select>
                <button className="danger" disabled={!!busy} onClick={() => end(s)} data-testid="end-share">End</button>
              </div>
              <div className="feed small">
                {shareEvents.filter((e) => e.shareId === s.id).slice(-12).reverse().map((e) => (
                  <div key={e.seq} className={e.kind === 'blocked' || e.kind === 'alert' ? 'bad' : ''}><span className="dim">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> {e.text}</div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {past.length > 0 && <div className="group" style={{ marginTop: 12 }}>
        {past.map((s) => <div key={s.id} className="small"><b>{s.projectName}</b> with {s.guest} · {s.state}{s.endReason ? ` (${s.endReason})` : ''}<div className="dim">Review the changes on your PC: <span className="mono">ccpocket share review {s.id}</span></div></div>)}
      </div>}

      <h2>Security alerts</h2>
      {alerts.length === 0 ? <p className="dim small">No alerts.</p> : (
        <div className="group" data-testid="alerts">
          {alerts.slice(-20).reverse().map((a, i) => <div key={`${a.at}-${i}`} className="small">{a.text}<div className="dim">{new Date(a.at).toLocaleString()}</div></div>)}
        </div>
      )}

      <h2>Panic</h2>
      <div className="group">
        <div className="small">Ends every share (and turns Tailscale Funnel off), closes every Claude terminal, and signs out every phone. Phones stay paired: you unlock again with your fingerprint.</div>
        <button className="danger block" disabled={busy === 'panic'} onClick={panic} data-testid="panic">{panicArmed ? 'Tap again to confirm panic' : 'Panic'}</button>
      </div>
    </main>
  );
}
