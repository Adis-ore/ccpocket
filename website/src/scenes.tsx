import type { CSSProperties } from 'react';

/** What the 3D phone's screen can show. Each page section names one of these in data-scene. */
export const SCENES = ['projects', 'terminal', 'keys', 'git', 'push', 'lock', 'share', 'limit', 'off'] as const;
export type SceneId = (typeof SCENES)[number];

const KEYCAPS = ['Esc', 'Tab', '⇧Tab', '^C', '↑', '⏎', '1', '2', '3', '←', '↓', '→'];
const PROJECTS: [string, string, 'need' | 'work' | 'done', string][] = [
  ['api-server', 'main · 2 changed', 'need', 'needs you'],
  ['landing-page', 'feature/hero', 'work', 'working'],
  ['notes-app', 'main · clean', 'done', 'finished'],
  ['mobile-client', 'fix/login', 'done', 'idle'],
  ['docs-site', 'main · clean', 'done', 'idle'],
  ['cli-tool', 'feature/flags', 'work', 'working'],
];

export function SceneScreen({ id }: { id: SceneId }) {
  switch (id) {
    case 'projects': return (<>
      <div className="ph-bar"><span className="dot" /> My PC · online</div>
      {PROJECTS.map(([name, branch, kind, label]) => (
        <div key={name} className={`ph-card${kind === 'need' ? ' alert' : ''}`}><b>{name}</b><small>{branch}</small><span className={`tag ${kind}`}>{label}</span></div>
      ))}
    </>);
    case 'terminal': return (<>
      <div className="ph-bar">api-server · terminal</div>
      <pre className="ph-term tall">{'> add dark mode to settings\n\nI will update src/theme.ts and the settings page.\n\n● Edit src/theme.ts\n● Edit src/Settings.tsx\n\nAllow Claude to run npm test?\n 1. Yes\n 2. No'}<span className="caret" /></pre>
      <div className="ph-compose">Message Claude…</div>
    </>);
    case 'keys': return (<>
      <div className="ph-bar">api-server · terminal</div>
      <pre className="ph-term tall">{'● Edit src/app.ts\n\nAllow Claude to edit src/app.ts?\n 1. Yes\n 2. Yes, and don\'t ask again\n 3. No'}</pre>
      <div className="ph-keys">{KEYCAPS.map((k, i) => <i key={k} style={{ '--k': i } as CSSProperties}>{k}</i>)}</div>
    </>);
    case 'git': return (<>
      <div className="ph-bar">api-server · changes · main</div>
      {[['M', 'src/theme.ts', '+24 −3'], ['M', 'src/Settings.tsx', '+11 −0'], ['A', 'src/dark.css', '+58']].map(([k, f, d]) => (
        <div key={f} className="ph-file"><b className={k === 'A' ? 'add' : 'mod'}>{k}</b><span>{f}</span><small>{d}</small></div>
      ))}
      <div className="ph-compose">Add dark mode</div>
      <div className="ph-row"><span className="ph-btn">Commit</span><span className="ph-btn solid">Push</span><span className="ph-btn">Pull</span></div>
    </>);
    case 'push': return (<>
      <div className="lockscreen"><b>9:41</b><small>Friday</small></div>
      <div className="notif n1"><i>cc</i><div><b>api-server needs you</b><small>Allow Claude to run npm test?</small></div></div>
      <div className="notif n2"><i>cc</i><div><b>landing-page finished</b><small>Claude is done. Tap to review.</small></div></div>
    </>);
    case 'lock': return (<>
      <div className="lockscreen"><b>ccpocket</b><small>Locked</small></div>
      <div className="fp" aria-hidden="true"><span /></div>
      <div className="center-text">Touch to unlock</div>
    </>);
    case 'share': return (<>
      <div className="ph-bar">Sharing &amp; security</div>
      <div className="ph-card alert ph-join"><b>Sam asks to join</b><small>api-server · can edit</small><span className="tag need">now</span></div>
      <div className="ph-row"><span className="ph-btn solid">Allow</span><span className="ph-btn">Deny</span></div>
      <div className="ph-feed">
        {[['14:02', 'Sam joined'], ['14:03', 'opened src/theme.ts'], ['14:05', 'saved src/theme.ts'], ['14:06', 'ran npm test (sandbox)']].map(([t, x], i) => <p key={t} style={{ '--k': i } as CSSProperties}><small>{t}</small>{x}</p>)}
      </div>
      <div className="ph-compose">Share ends in 1 h 52 min</div>
    </>);
    case 'limit': return (<>
      <div className="ph-bar"><span className="dot" /> My PC · online</div>
      <div className="ph-card"><b>api-server</b><small>main · 3 changed</small><span className="tag work">working</span></div>
      <div className="ph-wait">◷ Usage limit · continues after 3:45 PM</div>
      <div className="notif n1"><i>cc</i><div><b>api-server carried on</b><small>The limit reset, so ccpocket typed “continue”.</small></div></div>
    </>);
    case 'off': return null; // dark glass
  }
}
