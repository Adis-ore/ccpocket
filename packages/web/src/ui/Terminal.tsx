import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { onTerminal, useStore } from '../lib/store';

const KEYS: [string, string][] = [['Esc', '\x1b'], ['Tab', '\t'], ['⇧Tab', '\x1b[Z'], ['Ctrl+C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['Enter', '\r'], ['1', '1'], ['2', '2'], ['3', '3']];

export function TerminalTab({ projectId, shared }: { projectId: string; shared: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const send = useStore((s) => s.send);
  const online = useStore((s) => s.linkState.agentOnline && s.linkState.ws === 'open');
  const [text, setText] = useState('');
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    const term = new XTerm({ fontSize: 13, cursorBlink: false, disableStdin: true, scrollback: 5000, theme: { background: '#000000' }, fontFamily: 'ui-monospace, Menlo, Consolas, monospace' });
    const fit = new FitAddon();
    term.loadAddon(fit); term.open(host.current!); fit.fit();
    termRef.current = term; fitRef.current = fit;
    const off = onTerminal(projectId, (e) => {
      if (e.kind === 'replay') { term.reset(); term.write(e.data); setEnded(false); }
      else if (e.kind === 'data') term.write(e.data);
      else { term.write('\r\n[session ended]\r\n'); setEnded(true); }
    });
    const ro = new ResizeObserver(() => { fit.fit(); void send({ t: 'term.resize', projectId, cols: Math.max(20, term.cols), rows: Math.max(5, term.rows) }); });
    ro.observe(host.current!);
    return () => { off(); ro.disconnect(); void send({ t: 'term.close', projectId }); term.dispose(); };
  }, [projectId, send]);

  // (re)open whenever the PC becomes reachable
  useEffect(() => {
    const t = termRef.current;
    if (online && t) void send({ t: 'term.open', projectId, cols: Math.max(20, t.cols), rows: Math.max(5, t.rows) });
  }, [online, projectId, send]);

  const submit = () => {
    if (!text.trim()) return;
    const body = text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text; // bracketed paste keeps multi-line prompts in one piece
    void send({ t: 'term.input', projectId, data: body });
    window.setTimeout(() => void send({ t: 'term.input', projectId, data: '\r' }), 80);
    setText('');
  };

  return (
    <div className="stack">
      {shared && <div className="bar warn" style={{ position: 'static', borderRadius: 10 }} data-testid="shared-warning">This session may also be active in VS Code. Both can type, so outputs may interleave.</div>}
      <div className="term-wrap"><div ref={host} data-testid="terminal" style={{ height: '100%' }} /></div>
      {ended && <button className="block" onClick={() => void send({ t: 'term.open', projectId, cols: termRef.current?.cols ?? 80, rows: termRef.current?.rows ?? 24 })}>Restart Claude</button>}
      <div className="keys" role="toolbar" aria-label="Quick keys">
        {KEYS.map(([label, data]) => <button key={label} onClick={() => void send({ t: 'term.input', projectId, data })} data-testid={`key-${label}`}>{label}</button>)}
      </div>
      <textarea placeholder="Prompt for Claude…" value={text} onChange={(e) => setText(e.target.value)} data-testid="prompt" />
      <button className="primary block" onClick={submit} disabled={!text.trim()} data-testid="send">Send</button>
    </div>
  );
}
