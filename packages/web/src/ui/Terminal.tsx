import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { onTerminal, useStore } from '../lib/store';
import { IconBolt, IconClose, IconArrowDown, IconDown, IconEnter, IconLeft, IconRight, IconSend, IconShiftTab, IconUp } from './icons';

// Two rows of six: Esc/Tab/⇧Tab/^C/↑/Enter on top, answers and arrows below.
const KEYS: { label: string; data: string; cls?: string; icon?: ReactNode }[] = [
  { label: 'Esc', data: '\x1b', cls: 'esc' }, { label: 'Tab', data: '\t' }, { label: '⇧Tab', data: '\x1b[Z', icon: <IconShiftTab /> }, { label: 'Ctrl+C', data: '\x03', cls: 'stop' }, { label: '↑', data: '\x1b[A', icon: <IconUp /> }, { label: 'Enter', data: '\r', icon: <IconEnter /> },
  { label: '1', data: '1' }, { label: '2', data: '2' }, { label: '3', data: '3' }, { label: '←', data: '\x1b[D', icon: <IconLeft /> }, { label: '↓', data: '\x1b[B', icon: <IconArrowDown /> }, { label: '→', data: '\x1b[C', icon: <IconRight /> },
];
const DEFAULT_REPLIES = ['continue', 'yes, go ahead', 'run the tests', 'commit your work', 'explain what you changed'];
const loadReplies = (): string[] => { try { const v = JSON.parse(localStorage.getItem('ccp.replies') ?? 'null') as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 30) : DEFAULT_REPLIES; } catch { return DEFAULT_REPLIES; } };
const SHORT: Record<string, string> = { 'Ctrl+C': '^C' };

/** Drag-to-scroll (with a little inertia) for the terminal; xterm has no touch scrolling of its own. */
function attachTouchScroll(el: HTMLElement, term: XTerm, wheel: (up: boolean) => void) {
  let y = 0, last = 0, v = 0, raf = 0, rest = 0;
  const lineH = () => (el.clientHeight / Math.max(1, term.rows)) || 16;
  const scroll = (dy: number) => {
    rest += dy / lineH(); const n = Math.trunc(rest);
    if (!n) return;
    rest -= n;
    // Full-screen apps (alternate buffer) keep no scrollback here; they scroll themselves when sent mouse-wheel events.
    if (term.buffer.active.type === 'alternate' && term.modes.mouseTrackingMode !== 'none') { for (let i = 0; i < Math.min(Math.abs(n), 6); i++) wheel(n > 0); }
    else term.scrollLines(-n);
  };
  const stop = () => { cancelAnimationFrame(raf); };
  const down = (e: TouchEvent) => { cancelAnimationFrame(raf); y = e.touches[0]!.clientY; last = e.timeStamp; v = 0; rest = 0; };
  const move = (e: TouchEvent) => {
    e.preventDefault();
    const ny = e.touches[0]!.clientY, dt = Math.max(1, e.timeStamp - last);
    v = (ny - y) / dt; scroll(ny - y); y = ny; last = e.timeStamp;
  };
  const up = () => {
    let vel = v * 16;
    const step = () => { if (Math.abs(vel) < 0.4) return; scroll(vel); vel *= 0.94; raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
  };
  el.addEventListener('touchstart', down, { passive: true });
  el.addEventListener('touchmove', move, { passive: false });
  el.addEventListener('touchend', up); el.addEventListener('touchcancel', up);
  return { stop, detach: () => { cancelAnimationFrame(raf); el.removeEventListener('touchstart', down); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', up); el.removeEventListener('touchcancel', up); } };
}

export function TerminalTab({ projectId, shared }: { projectId: string; shared: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const stopRef = useRef<() => void>(() => undefined);
  const send = useStore((s) => s.send);
  const online = useStore((s) => s.linkState.agentOnline && s.linkState.ws === 'open');
  const [text, setText] = useState('');
  const [ended, setEnded] = useState(false);
  const [away, setAway] = useState(false);
  const [replies, setReplies] = useState<string[]>(loadReplies);
  const [showReplies, setShowReplies] = useState(false);
  const saveReplies = (r: string[]) => { setReplies(r); try { localStorage.setItem('ccp.replies', JSON.stringify(r)); } catch { /* private mode */ } };

  useEffect(() => {
    const el = host.current!;
    const size = Number((() => { try { return localStorage.getItem('ccp.termfont'); } catch { return null; } })() ?? 13);
    const term = new XTerm({ fontSize: size >= 10 && size <= 22 ? size : 13, cursorBlink: false, disableStdin: true, scrollback: 5000, theme: { background: '#07080d', foreground: '#e6e5f0', cursor: '#8b7cff', selectionBackground: '#8b7cff55' }, fontFamily: 'ui-monospace, Menlo, Consolas, monospace' });
    const fit = new FitAddon();
    term.loadAddon(fit); term.open(el); fit.fit();
    termRef.current = term;
    const sync = () => { const b = term.buffer.active; el.dataset.scrollY = String(b.viewportY); setAway(b.viewportY < b.baseY); };
    const sub = term.onScroll(sync); const sub2 = term.onWriteParsed(sync);
    const ts = attachTouchScroll(el, term, (up) => void send({ t: 'term.input', projectId, data: up ? '\x1b[<64;1;1M' : '\x1b[<65;1;1M' }));
    const detach = ts.detach; stopRef.current = ts.stop;
    const off = onTerminal(projectId, (e) => {
      if (e.kind === 'replay') { term.reset(); term.write(e.data); setEnded(false); }
      else if (e.kind === 'data') term.write(e.data);
      else { term.write('\r\n[session ended]\r\n'); setEnded(true); }
    });
    const ro = new ResizeObserver(() => { fit.fit(); void send({ t: 'term.resize', projectId, cols: Math.max(20, term.cols), rows: Math.max(5, term.rows) }); });
    ro.observe(el);
    return () => { off(); detach(); sub.dispose(); sub2.dispose(); ro.disconnect(); void send({ t: 'term.close', projectId }); term.dispose(); };
  }, [projectId, send]);

  // (re)open whenever the PC becomes reachable
  useEffect(() => {
    const t = termRef.current;
    if (online && t) void send({ t: 'term.open', projectId, cols: Math.max(20, t.cols), rows: Math.max(5, t.rows) });
  }, [online, projectId, send]);

  // grow the prompt box with its content
  useEffect(() => { const a = area.current; if (a) { a.style.height = 'auto'; a.style.height = `${Math.min(a.scrollHeight, 140)}px`; } }, [text]);

  const submit = () => {
    if (!text.trim()) return;
    const body = text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text; // bracketed paste keeps multi-line prompts in one piece
    void send({ t: 'term.input', projectId, data: body });
    window.setTimeout(() => void send({ t: 'term.input', projectId, data: '\r' }), 80);
    setText(''); termRef.current?.scrollToBottom();
  };

  return (
    <>
      {shared && <div className="note" data-testid="shared-warning">This session may also be open in VS Code. Both can type, so output may interleave.</div>}
      <div className="term-wrap">
        <div ref={host} className="term-host" data-testid="terminal" />
        {away && <button className="term-latest" onClick={() => { stopRef.current(); termRef.current?.scrollToBottom(); }} data-testid="latest"><IconDown /> Latest</button>}
        {ended && <button className="term-latest restart" onClick={() => void send({ t: 'term.open', projectId, cols: termRef.current?.cols ?? 80, rows: termRef.current?.rows ?? 24 })}>Restart Claude</button>}
      </div>
      <div className="dock">
        <div className="keys" role="toolbar" aria-label="Quick keys">
          {KEYS.map((k) => <button key={k.label} className={k.cls} aria-label={k.label} onClick={() => void send({ t: 'term.input', projectId, data: k.data })} data-testid={`key-${k.label}`}>{k.icon ?? SHORT[k.label] ?? k.label}</button>)}
        </div>
        {showReplies && (
          <div className="replies" data-testid="replies">
            {replies.map((r) => (
              <span key={r} className="reply"><button onClick={() => { setText((t) => (t ? `${t} ${r}` : r)); area.current?.focus(); }}>{r}</button><button className="x" aria-label={`Remove ${r}`} onClick={() => saveReplies(replies.filter((x) => x !== r))}><IconClose /></button></span>
            ))}
            <button className="reply-save" disabled={!text.trim() || replies.includes(text.trim())} onClick={() => saveReplies([text.trim(), ...replies])} data-testid="save-reply">+ Save current text</button>
          </div>
        )}
        <div className="composer">
          <button className={`bolt ${showReplies ? 'on' : ''}`} onClick={() => setShowReplies((v) => !v)} aria-label="Quick replies" aria-pressed={showReplies} data-testid="replies-toggle"><IconBolt /></button>
          <textarea ref={area} rows={1} placeholder="Message Claude…" value={text} onChange={(e) => setText(e.target.value)} data-testid="prompt" />
          <button className="primary send" onClick={submit} disabled={!text.trim()} aria-label="Send" data-testid="send"><IconSend /></button>
        </div>
      </div>
    </>
  );
}
