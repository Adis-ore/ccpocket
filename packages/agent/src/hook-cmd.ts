import { loadLocal } from './store.js';

async function readStdin(ms: number): Promise<string> {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    let s = ''; const t = setTimeout(() => resolve(s), ms);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { s += c; });
    process.stdin.on('end', () => { clearTimeout(t); resolve(s); });
  });
}

/** Hooks must never break or slow Claude: always exit 0 quickly, ignore every failure. */
export async function hookCommand(event: string): Promise<void> {
  try {
    const l = loadLocal();
    if (!l || !/^[A-Za-z]+$/.test(event)) return;
    let body: unknown = {};
    try { body = JSON.parse((await readStdin(1500)) || '{}'); } catch { body = {}; }
    await fetch(`http://127.0.0.1:${l.port}/hook/${event}`, {
      method: 'POST', headers: { authorization: `Bearer ${l.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(1500),
    });
  } catch { /* agent not running: fine */ }
  process.exit(0);
}
