import { useEffect } from 'react';
import { IconAlert, IconCheck, IconClock, IconHand, IconPulse, IconResume } from './icons';
import { newReqId, useStore } from '../lib/store';

const ICON = { finished: <IconCheck />, 'needs-you': <IconHand />, error: <IconAlert />, limited: <IconClock />, resumed: <IconResume /> } as const;
const when = (t: number) => {
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
export function ActivityTab({ projectId }: { projectId: string }) {
  const events = useStore((s) => s.events);
  const send = useStore((s) => s.send);
  useEffect(() => { void send({ t: 'activity.list', reqId: newReqId() }); }, [send]);
  const mine = events.filter((e) => e.projectId === projectId).slice().reverse();
  if (!mine.length) return <div className="empty"><div className="tile big"><IconPulse /></div><b>Nothing yet</b><p className="small dim">When Claude finishes, needs you or hits a usage limit, it shows up here.</p></div>;
  return (
    <ol className="tl" data-testid="timeline">
      {mine.map((e, i) => (
        <li key={i} className={`ev ${e.kind}`}>
          <span className="ev-icon">{ICON[e.kind]}</span>
          <div className="grow"><div>{e.text}</div><div className="dim xs">{when(e.at)}</div></div>
        </li>
      ))}
    </ol>
  );
}
