import { PHONE } from './Phone3D';

/* ------------------------------------------------------------------------------------------------------------------
 * One requestAnimationFrame loop drives the page:
 *  - smooth wheel scrolling: the page is a normal long document, and wheel input eases towards its target instead of
 *    jumping (touch, keys and the scrollbar stay native),
 *  - the fixed 3D phone: its position, size, rotation and screen follow the eased scroll position, so it keeps turning
 *    and changing while the text scrolls past it,
 *  - the light on the phone: every edge face is coloured from its angle to the light (solid colours, no gradients),
 *  - the current chapter in the dots and the nav.
 * Everything reads the same eased value in the same frame, so nothing trails behind anything else.
 * ------------------------------------------------------------------------------------------------------------------ */

type Pose = { x: number; y: number; s: number; rx: number; ry: number; rz: number };
const P = (x: number, y: number, s: number, rx: number, ry: number, rz: number): Pose => ({ x, y, s, rx, ry, rz });

/** The phone while each section is centred in the window: x/y in % of the window from its centre, s a size factor,
 *  rx/ry/rz in degrees. Angles keep counting past 360 so the phone always carries on turning the same way. */
const DESK: Record<string, Pose> = {
  top: P(12, -3, 1.08, 40, -24, 30),
  day: P(22, 1, .92, 6, -26, 3),
  f0: P(-22, 0, .92, -4, 24, -4),
  f1: P(22, 1, .96, 10, -18, 5),
  f2: P(-21, 0, .92, -8, 30, -7),
  f3: P(22, 0, .92, 12, -32, 0),
  f4: P(-22, 1, .96, -3, 20, 8),
  f5: P(22, 0, .92, 6, -22, -4),
  f6: P(-22, 1, .94, -6, 26, -5),
  f7: P(22, 0, .92, 8, -24, 4),
  privacy: P(0, 3, 1.18, 0, 0, 0),
  how: P(23, 0, .9, -6, 158, 6),
  security: P(-23, 0, .9, 4, 336, -4),
  install: P(27, 10, .72, 58, 350, -28),
  faq: P(30, -95, .55, 72, 410, -50),
};
/** On a phone the 3D phone stays in the upper part of the screen and the text cards pass over it. */
const SMALL: Record<string, Pose> = {
  ...Object.fromEntries(Object.entries(DESK).map(([k, p]) => [k, { ...p, x: p.x * .18, y: -16 }])),
  top: P(3, -19, .96, 38, -22, 26),
  privacy: P(0, -6, 1.1, 0, 0, 0),
  install: P(0, -80, .6, 58, 350, -28),
  faq: P(0, -125, .5, 72, 410, -50),
};

const RAD = Math.PI / 180;
const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const inOut = (t: number) => (t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const outQuart = (t: number) => 1 - (1 - t) ** 4;
const hold = (t: number) => clamp((t - .1) / .8); // the phone rests for a moment while a section is centred
const mix = (a: Pose, b: Pose, t: number): Pose => ({
  x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, s: a.s + (b.s - a.s) * t,
  rx: a.rx + (b.rx - a.rx) * t, ry: a.ry + (b.ry - a.ry) * t, rz: a.rz + (b.rz - a.rz) * t,
});

type V3 = [number, number, number];
type M3 = [number, number, number, number, number, number, number, number, number];
const unit = (x: number, y: number, z: number): V3 => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const KEY = unit(-.55, -.75, .5); // main light: upper left, in front (CSS axes: y down, z towards the viewer)
const RIM = unit(.9, .1, -.35);   // aqua rim light: right, a little behind

/** The matrix of CSS `rotateX(rx) rotateY(ry) rotateZ(rz)`. */
function rotation(rx: number, ry: number, rz: number): M3 {
  const ca = Math.cos(rx * RAD), sa = Math.sin(rx * RAD), cb = Math.cos(ry * RAD), sb = Math.sin(ry * RAD), cc = Math.cos(rz * RAD), sc = Math.sin(rz * RAD);
  return [
    cb * cc, -cb * sc, sb,
    ca * sc + sa * sb * cc, ca * cc - sa * sb * sc, -sa * cb,
    sa * sc - ca * sb * cc, sa * cc + ca * sb * sc, ca * cb,
  ];
}

/** Colour of an edge face with world normal n: dark metal, lit violet-white by the key light and aqua by the rim. */
function metal(n: V3) {
  const k = Math.max(0, dot(n, KEY)), r = Math.max(0, dot(n, RIM)), s = k ** 8;
  const c = (base: number, key: number, rim: number) => Math.round(Math.min(255, base + key * k + rim * r + 105 * s));
  return `rgb(${c(22, 126, 40)} ${c(23, 118, 105)} ${c(34, 168, 99)})`;
}

type Anchor = { y: number; top: number; pose: string; scene: string; chapter: string };

export function runStage(): () => void {
  const stage = document.querySelector<HTMLElement>('.stage');
  const rig = stage?.querySelector<HTMLElement>('.rig');
  const front = rig?.querySelector<HTMLElement>('.face.front');
  const back = rig?.querySelector<HTMLElement>('.face.back');
  if (!stage || !rig || !front || !back) return () => {};
  const frontShade = front.querySelector<HTMLElement>('.shade')!;
  const backShade = back.querySelector<HTMLElement>('.shade')!;
  const glare = front.querySelector<HTMLElement>('.glare')!;
  const scenes = [...rig.querySelectorAll<HTMLElement>('.scene')];
  const edges = [...rig.querySelectorAll<HTMLElement>('.edge')].map((el) => {
    const a = Number(el.dataset.a) * RAD;
    return { el, nx: Math.cos(a), ny: Math.sin(a), last: '' };
  });
  const sections = [...document.querySelectorAll<HTMLElement>('[data-pose]')];
  const nav = document.querySelector<HTMLElement>('.nav');
  const dots = [...document.querySelectorAll<HTMLElement>('[data-dot]')];
  const links = [...document.querySelectorAll<HTMLElement>('[data-nav]')];
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mouse = matchMedia('(pointer: fine)').matches;

  let small = false, base = 1, persp = 1500, anchors: Anchor[] = [];
  let target = scrollY, current = scrollY, wheeling = false;
  let glide: { from: number; to: number; t0: number; dur: number } | null = null;
  const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
  const born = performance.now();
  const INTRO_MS = still ? 0 : 1900;
  const maxY = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);

  const measure = () => {
    small = innerWidth <= 820;
    persp = small ? 1100 : 1500;
    stage.style.perspective = `${persp}px`;
    base = small
      ? Math.min(innerHeight * .5 / PHONE.H, innerWidth * .6 / PHONE.W)
      : Math.min(innerHeight * .74 / PHONE.H, innerWidth * .3 / PHONE.W);
    const max = maxY();
    anchors = sections.map((el) => {
      const r = el.getBoundingClientRect();
      const top = r.top + scrollY;
      return { top, y: clamp(top + r.height / 2 - innerHeight / 2, 0, max), pose: el.dataset.pose ?? 'top', scene: el.dataset.scene ?? '', chapter: el.dataset.chapter ?? '' };
    });
    if (anchors[0]) anchors[0].y = 0;
    target = clamp(target, 0, max);
    wake();
  };

  let scene = '', chapter = '', tucked = false, navY = 0, frontOn = true, backOn = true;
  const render = (y: number, now: number) => {
    const table = small ? SMALL : DESK;
    let i = 0;
    while (i < anchors.length - 1 && anchors[i + 1]!.y <= y) i++;
    const a = anchors[i], b = anchors[i + 1] ?? a;
    if (!a || !b) return;
    const span = b.y - a.y;
    const t = span > 1 ? inOut(hold((y - a.y) / span)) : 0;
    let p = mix(table[a.pose] ?? DESK.top!, table[b.pose] ?? DESK.top!, t);

    const intro = INTRO_MS ? clamp((now - born) / INTRO_MS) : 1;
    if (intro < 1) {
      const e = outQuart(intro);
      p = mix({ ...p, y: p.y + 34, s: p.s * .82, rx: p.rx + 30, ry: p.ry - 60, rz: p.rz - 18 }, p, e);
    }
    stage.style.opacity = intro < 1 ? clamp(intro * 2.4).toFixed(3) : '1';
    if (mouse && !still) p = { ...p, rx: p.rx - tilt.y * 5, ry: p.ry + tilt.x * 7 };
    if (still) { const flip = Math.round(p.ry / 180) * 180; p = { ...p, rx: p.rx * .25, rz: p.rz * .25, ry: flip + (p.ry - flip) * .25 }; }

    const S = p.s * base, X = p.x * innerWidth / 100, Y = p.y * innerHeight / 100;
    rig.style.transform = `translate3d(${X.toFixed(2)}px, ${Y.toFixed(2)}px, 0) scale(${S.toFixed(4)}) rotateX(${p.rx.toFixed(3)}deg) rotateY(${p.ry.toFixed(3)}deg) rotateZ(${p.rz.toFixed(3)}deg)`;

    const m = rotation(p.rx, p.ry, p.rz);
    for (const e of edges) {
      const c = metal([m[0] * e.nx + m[1] * e.ny, m[3] * e.nx + m[4] * e.ny, m[6] * e.nx + m[7] * e.ny]);
      if (c !== e.last) { e.el.style.backgroundColor = c; e.last = c; }
    }
    // Which big face looks at the camera. Exact for a flat face, perspective included: the camera sits `persp` px in
    // front of the stage centre, and a face is visible when its outward normal points towards it.
    const nf: V3 = [m[2], m[5], m[8]];
    const h = S * PHONE.D / 2;
    const sees = (sign: 1 | -1) => sign * (nf[0] * -(X + sign * h * nf[0]) + nf[1] * -(Y + sign * h * nf[1]) + nf[2] * (persp - sign * h * nf[2])) > 0;
    const fOn = sees(1), bOn = sees(-1);
    if (fOn !== frontOn) { front.style.visibility = fOn ? '' : 'hidden'; frontOn = fOn; }
    if (bOn !== backOn) { back.style.visibility = bOn ? '' : 'hidden'; backOn = bOn; }
    if (fOn) {
      frontShade.style.opacity = (clamp(1 - nf[2]) * .6).toFixed(3);
      glare.style.transform = `translate3d(${((-nf[0] * 2.4 - nf[1] * 1.2) * 100 + 90).toFixed(1)}%, 0, 0) rotate(22deg)`;
    }
    if (bOn) {
      const nb: V3 = [-nf[0], -nf[1], -nf[2]];
      backShade.style.opacity = clamp(.6 - .55 * Math.max(0, dot(nb, KEY)) - .25 * Math.max(0, dot(nb, RIM))).toFixed(3);
    }

    const want = t < .5 ? a.scene : b.scene;
    if (want && want !== scene) {
      scene = want;
      rig.dataset.scene = want;
      for (const s of scenes) s.classList.toggle('on', s.dataset.id === want);
    }

    const line = y + innerHeight * .45;
    let c = anchors[0]?.chapter ?? '';
    for (const an of anchors) if (an.top <= line) c = an.chapter;
    if (c !== chapter) {
      chapter = c;
      for (const d of dots) d.classList.toggle('on', d.dataset.dot === c);
      for (const l of links) if (l.dataset.nav === c) l.setAttribute('aria-current', 'location'); else l.removeAttribute('aria-current');
    }

    // the header steps aside while reading downwards and comes back on the way up
    if (nav && Math.abs(y - navY) > 8) {
      const tuck = y > navY && y > innerHeight * .5;
      if (tuck !== tucked) { nav.classList.toggle('tuck', tuck); tucked = tuck; }
      navY = y;
    }
  };

  let raf = 0, last = 0;
  const wake = () => { if (!raf) raf = requestAnimationFrame(tick); };
  function tick(now: number) {
    raf = 0;
    const dt = last ? Math.min(.05, (now - last) / 1000) : 1 / 60;
    last = now;
    let busy = false;
    if (glide) {
      const g = glide, k = clamp((now - g.t0) / g.dur);
      current = target = g.from + (g.to - g.from) * inOut(k);
      window.scrollTo(0, current);
      if (k >= 1) glide = null; else busy = true;
    } else if (wheeling) {
      current += (target - current) * (1 - Math.exp(-dt * 6.5));
      if (Math.abs(target - current) < .5) { current = target; wheeling = false; } else busy = true;
      window.scrollTo(0, current);
    } else {
      current = target = scrollY;
    }
    if (mouse && !still) {
      const f = 1 - Math.exp(-dt * 3.5);
      tilt.x += (tilt.tx - tilt.x) * f;
      tilt.y += (tilt.ty - tilt.y) * f;
      if (Math.abs(tilt.tx - tilt.x) + Math.abs(tilt.ty - tilt.y) > .002) busy = true;
    }
    if (now - born < INTRO_MS) busy = true;
    render(current, now);
    if (busy) wake(); else last = 0;
  }

  const onWheel = (e: WheelEvent) => {
    if (still || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // pinch-zoom, sideways code blocks
    e.preventDefault();
    if (!wheeling) current = target = scrollY;
    glide = null;
    target = clamp(target + e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1), 0, maxY());
    wheeling = true;
    wake();
  };
  const onScroll = () => {
    // keys, the scrollbar, touch or find-in-page moved the page while we were easing: follow them instead
    if ((wheeling || glide) && Math.abs(scrollY - current) > 3) { wheeling = false; glide = null; }
    wake();
  };
  const onPointer = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    tilt.tx = e.clientX / innerWidth * 2 - 1;
    tilt.ty = e.clientY / innerHeight * 2 - 1;
    wake();
  };

  /** Glide to a section (nav links, dots, #hash). The phone turns through every pose on the way, like a fast scroll. */
  const go = (id: string, instant = false) => {
    const el = id && id !== 'top' ? document.getElementById(id) : null;
    if (id && id !== 'top' && !el) return;
    const to = el ? clamp(el.getBoundingClientRect().top + scrollY, 0, maxY()) : 0;
    wheeling = false;
    if (instant || still) { glide = null; window.scrollTo(0, to); current = target = to; }
    else glide = { from: scrollY, to, t0: performance.now(), dur: Math.min(1800, 650 + Math.abs(to - scrollY) * .12) };
    el?.focus({ preventScroll: true });
    wake();
  };
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
    if (!a) return;
    e.preventDefault();
    const id = a.getAttribute('href')!.slice(1);
    history.replaceState(null, '', id && id !== 'top' ? `#${id}` : location.pathname + location.search);
    go(id);
  };
  const onHash = () => go(location.hash.slice(1));

  const io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
  }, { rootMargin: '0px 0px -8% 0px' });
  for (const el of document.querySelectorAll('.rv')) { if (still) el.classList.add('in'); else io.observe(el); }

  const ro = new ResizeObserver(() => measure());
  ro.observe(document.body);
  addEventListener('resize', measure);
  addEventListener('wheel', onWheel, { passive: false });
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('pointermove', onPointer, { passive: true });
  addEventListener('hashchange', onHash);
  document.addEventListener('click', onClick);

  measure();
  const deep = location.hash.slice(1);
  if (deep) { go(deep, true); void document.fonts?.ready.then(() => { if (scrollY === current) { measure(); go(deep, true); } }); }
  wake();

  return () => {
    cancelAnimationFrame(raf);
    io.disconnect();
    ro.disconnect();
    removeEventListener('resize', measure);
    removeEventListener('wheel', onWheel);
    removeEventListener('scroll', onScroll);
    removeEventListener('pointermove', onPointer);
    removeEventListener('hashchange', onHash);
    document.removeEventListener('click', onClick);
  };
}
