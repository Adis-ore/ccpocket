import { SCENES, SceneScreen } from './scenes';

/**
 * A real 3D phone built from flat CSS faces: a front (the live screen), a back, and the rounded edge.
 * Each straight edge is one face; each rounded corner is approximated by a few thin strips.
 * stage.ts moves and turns the whole rig with the scroll position and colours every edge face from its angle to
 * the light, so the phone reads as a solid object from every side without any gradients.
 */
export const PHONE = { W: 300, H: 620, D: 26, R: 46 } as const;
const STRIPS = 4; // per rounded corner
const RAD = Math.PI / 180;

type Edge = { a: number; x: number; y: number; len: number };
const EDGES: Edge[] = (() => {
  const { W, H, R } = PHONE;
  const out: Edge[] = [
    { a: 0, x: W / 2, y: 0, len: H - 2 * R },
    { a: 90, x: 0, y: H / 2, len: W - 2 * R },
    { a: 180, x: -W / 2, y: 0, len: H - 2 * R },
    { a: 270, x: 0, y: -H / 2, len: W - 2 * R },
  ];
  const half = 45 / STRIPS;
  const corners: [number, number, number][] = [[W / 2 - R, H / 2 - R, 0], [-W / 2 + R, H / 2 - R, 90], [-W / 2 + R, -H / 2 + R, 180], [W / 2 - R, -H / 2 + R, 270]];
  for (const [cx, cy, a0] of corners) {
    for (let k = 0; k < STRIPS; k++) {
      const a = a0 + (2 * k + 1) * half;
      out.push({ a, x: cx + R * Math.cos(a * RAD), y: cy + R * Math.sin(a * RAD), len: 2 * R * Math.tan(half * RAD) + 1 });
    }
  }
  return out;
})();

/** ccpocket's mark in the site palette: a prompt chevron and a cursor. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="24" fill="currentColor" opacity=".14" />
      <path d="M30 33 50 50 30 67" fill="none" stroke="var(--violet)" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="55" y="62" width="18" height="11" rx="3" fill="var(--aqua)" />
    </svg>
  );
}

export function Phone3D() {
  const { W, H, D } = PHONE;
  const face = { width: W, height: H, left: -W / 2, top: -H / 2 };
  return (
    <div className="stage" aria-hidden="true">
      <div className="rig">
        {EDGES.map((e, i) => (
          <i key={i} className="edge" data-a={e.a}
            style={{ width: D, height: e.len, left: -D / 2, top: -e.len / 2, transform: `translate3d(${e.x}px, ${e.y}px, 0) rotateZ(${e.a}deg) rotateY(90deg)` }} />
        ))}
        <div className="face front" style={{ ...face, transform: `translateZ(${D / 2}px)` }}>
          <div className="screen">
            <i className="island" />
            <div className="status"><b>9:41</b><span><i /><i /><i /></span></div>
            {SCENES.map((id) => <div key={id} className="scene" data-id={id}><SceneScreen id={id} /></div>)}
            <i className="home" />
            <i className="glare" />
          </div>
          <i className="shade" />
        </div>
        <div className="face back" style={{ ...face, transform: `rotateY(180deg) translateZ(${D / 2}px)` }}>
          <div className="cam"><i /><i /><i /></div>
          <div className="brandmark"><Mark size={70} /><b>ccpocket</b><small>End-to-end encrypted</small></div>
          <i className="shade" />
        </div>
      </div>
    </div>
  );
}
