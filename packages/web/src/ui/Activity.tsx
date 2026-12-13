import { useEffect } from 'react';
import { IconAlert, IconCheck, IconClock, IconHand, IconResume } from './icons';
import { newReqId, useStore } from '../lib/store';

const ICON = { finished: <IconCheck />, 'needs-you': <IconHand />, error: <IconAlert />, limited: <IconClock />, resumed: <IconResume /> } as const;
const COLOR = { finished: 'var(--ok)', 'needs-you': 'var(--bad)', error: 'var(--warn)', limited: 'var(--warn)', resumed: 'var(--ok)' } as const;
export function ActivityTab({ projectId }: { projectId: string }) {
  const events = useStore((s) => s.events);
  const send = useStore((s) => s.send);
  useEffect(() => { void send({ t: 'activity.list', reqId: newReqId() }); }, [send]);
  const mine = events.filter((e) => e.projectId === projectId).slice().reverse();
  if (!mine.length) return <p className="dim">Nothing yet. Finished and needs-input events will show up here.</p>;
  return <div className="tl" data-testid="timeline">{mine.map((e, i) => <div key={i}><div className="row nowrap" style={{ color: COLOR[e.kind] }}>{ICON[e.kind]}<span style={{ color: 'var(--text)' }}>{e.text}</span></div><div className="dim small">{new Date(e.at).toLocaleString()}</div></div>)}</div>;
}
