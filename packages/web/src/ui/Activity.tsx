import { useEffect } from 'react';
import { newReqId, useStore } from '../lib/store';

const ICON = { finished: '✅', 'needs-you': '✋', error: '⚠️' } as const;
export function ActivityTab({ projectId }: { projectId: string }) {
  const events = useStore((s) => s.events);
  const send = useStore((s) => s.send);
  useEffect(() => { void send({ t: 'activity.list', reqId: newReqId() }); }, [send]);
  const mine = events.filter((e) => e.projectId === projectId).slice().reverse();
  if (!mine.length) return <p className="dim">Nothing yet. Finished and needs-input events will show up here.</p>;
  return <div className="tl" data-testid="timeline">{mine.map((e, i) => <div key={i}><div>{ICON[e.kind]} {e.text}</div><div className="dim small">{new Date(e.at).toLocaleString()}</div></div>)}</div>;
}
