import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { auditPath } from './paths.js';

/**
 * ~/.ccpocket/audit.log: append-only (O_APPEND, mode 600), one JSON object per line, each carrying the SHA-256 of the
 * line before it ("prev"), so editing, removing or reordering a line breaks the chain and `ccpocket audit` reports it.
 * Secrets never go in: keys that look like secrets are dropped and every value is shortened.
 * Several processes (the service and CLI commands) append, so writes take a small lock file.
 */
export interface AuditEntry { at: string; event: string; detail: Record<string, unknown>; prev: string }
const GENESIS = '0'.repeat(64);
const SECRET_KEY = /token|secret|password|passwd|cookie|session|code|key|authorization|ciphertext|nonce/i;
export const lineHash = (line: string) => createHash('sha256').update(line).digest('hex');

function scrub(v: unknown, depth = 0): unknown {
  if (depth > 3) return '…';
  if (typeof v === 'string') return v.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 300);
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => scrub(x, depth + 1));
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 30)) if (!SECRET_KEY.test(k) && x !== undefined) out[k] = scrub(x, depth + 1);
    return out;
  }
  return undefined;
}

function lastLine(path: string): string | null {
  if (!existsSync(path)) return null;
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    if (!size) return null;
    const n = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    return lines.at(-1) ?? null;
  } finally { closeSync(fd); }
}

function withLock<T>(path: string, fn: () => T): T {
  const lock = `${path}.lock`;
  const end = Date.now() + 3000;
  for (;;) {
    try { closeSync(openSync(lock, 'wx', 0o600)); break; }
    catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) unlinkSync(lock); } catch { /* gone */ }
      if (Date.now() > end) throw new Error('audit log is locked');
      const t = Date.now() + 15; while (Date.now() < t) { /* brief spin: appends take microseconds */ }
    }
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch { /* */ } }
}

export function appendAudit(event: string, detail: Record<string, unknown> = {}, path = auditPath()): void {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    withLock(path, () => {
      const prev = lastLine(path);
      const entry: AuditEntry = { at: new Date().toISOString(), event: String(event).slice(0, 60), detail: (scrub(detail) as Record<string, unknown>) ?? {}, prev: prev ? lineHash(prev) : GENESIS };
      const fd = openSync(path, 'a', 0o600);
      try { writeSync(fd, JSON.stringify(entry) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
      chmodSync(path, 0o600);
    });
  } catch { /* the audit log must never take the agent down; `ccpocket audit` reports gaps */ }
}

export interface AuditCheck { ok: boolean; lines: number; entries: AuditEntry[]; problem?: string; badLine?: number; modeOk: boolean }

/** Read and verify the whole chain. */
export function verifyAudit(path = auditPath()): AuditCheck {
  if (!existsSync(path)) return { ok: true, lines: 0, entries: [], modeOk: true };
  const modeOk = process.platform === 'win32' || (statSync(path).mode & 0o077) === 0;
  const lines = readFileSync(path, 'utf8').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const entries: AuditEntry[] = [];
  let prev = GENESIS;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    let e: AuditEntry;
    try { e = JSON.parse(l) as AuditEntry; } catch { return { ok: false, lines: lines.length, entries, problem: 'unreadable line', badLine: i + 1, modeOk }; }
    if (e.prev !== prev) return { ok: false, lines: lines.length, entries, problem: i === 0 ? 'the first line does not start the chain (lines were removed from the top?)' : 'a line before this one was changed, removed or reordered', badLine: i + 1, modeOk };
    entries.push(e);
    prev = lineHash(l);
  }
  return { ok: modeOk, lines: lines.length, entries, problem: modeOk ? undefined : 'the file can be read by other users (should be mode 600)', modeOk };
}
