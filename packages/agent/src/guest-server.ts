import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import pty from '@homebridge/node-pty-prebuilt-multiarch';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { SHARE_MODE_RANK, ShareMode } from '@ccpocket/shared';
import { PathError, folderBytes, listTree, readInside, removeInside, writeInside } from './safe-path.js';
import { DEFAULT_LIMITS, TERMINAL_CMD, killContainer, killShareContainers, runArgs, type Limits, type Runtime } from './sandbox.js';

/**
 * The guest listener: a separate process with its own port that serves ONLY guest endpoints under /g/<share>/.
 * It knows nothing of the owner's app, relay, keys or local API; it holds no owner secrets. Tailscale Funnel points at
 * this port while a share is active. Every guest action is reported to the agent (over the IPC channel), which shows
 * it live to the owner and decides joins.
 */

export interface GuestShare {
  id: string; guest: string; projectName: string; mode: ShareMode; expiresAt: number; work: string;
  inviteHash: string; codeHash: string; image: string; limits: Limits;
}
export const ToListener = z.discriminatedUnion('t', [
  z.object({ t: z.literal('share.add'), share: z.object({
    id: z.string().regex(/^s[0-9a-f]{12}$/), guest: z.string().max(60), projectName: z.string().max(200), mode: ShareMode,
    expiresAt: z.number(), work: z.string(), inviteHash: z.string().length(64), codeHash: z.string().length(64), image: z.string().max(300),
    limits: z.object({ cpus: z.number(), memoryMb: z.number(), pids: z.number(), fileMb: z.number(), tmpMb: z.number(), network: z.boolean(), diskMb: z.number() }),
  }) }),
  z.object({ t: z.literal('share.mode'), id: z.string(), mode: ShareMode }),
  z.object({ t: z.literal('share.end'), id: z.string(), reason: z.string().max(200) }),
  z.object({ t: z.literal('join.decision'), id: z.string(), joinId: z.string(), approve: z.boolean() }),
  z.object({ t: z.literal('stop') }),
]);
export type ToListener = z.infer<typeof ToListener>;
export type GuestEventKind = 'open' | 'save' | 'create' | 'delete' | 'command' | 'terminal' | 'blocked' | 'alert';
export type FromListener =
  | { t: 'ready'; port: number }
  | { t: 'join'; id: string; joinId: string; agent: string }
  | { t: 'event'; id: string; kind: GuestEventKind; path?: string; detail?: string; bytes?: number }
  | { t: 'leave'; id: string }
  | { t: 'share.ended'; id: string };

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const eqHash = (plain: string, hash: string) => { const a = Buffer.from(sha256(plain), 'hex'), b = Buffer.from(hash, 'hex'); return a.length === b.length && timingSafeEqual(a, b); };
/** One-time codes are typed by people: case, spaces and dashes do not matter. */
export const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newInviteCode(): string {
  const b = randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[b[i]! % CODE_ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

class Bucket {
  private tokens: number; private last = Date.now();
  constructor(private cap: number, private perSec: number) { this.tokens = cap; }
  take(n = 1): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.cap, this.tokens + ((now - this.last) / 1000) * this.perSec); this.last = now;
    if (this.tokens < n) return false;
    this.tokens -= n; return true;
  }
}

export const LIMITS = {
  maxCodeTries: 5, joinWaitMs: 5 * 60_000, maxFileBytes: 1024 * 1024, maxBody: 1_200_000, bulkReadFiles: 40, bulkWindowMs: 10 * 60_000,
  readsPerMin: 60, writesPerMin: 120, apiPerMin: 600, wsPerShare: 3, termOutBytesPerSec: 512 * 1024,
  /** how often each share checks its disk use and end time */
  sweepMs: 10_000,
};

interface Term { proc: pty.IPty; name: string; line: string; esc: boolean; ring: string }
interface Live extends GuestShare {
  failedCodes: number; burned: boolean; joined: boolean; overQuota: boolean;
  pending: { joinId: string; status: 'pending' | 'approved' | 'denied'; claimed: boolean; timer: NodeJS.Timeout } | null;
  sessionHash: string | null; sockets: Set<WebSocket>; term: Term | null; termSeq: number;
  reads: Bucket; writes: Bucket; api: Bucket; readLog: Map<string, number>; lastBulkAlert: number; baseBytes: number; quotaTimer: NodeJS.Timeout | null;
}

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), display-capture=(), clipboard-read=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};
const TYPES: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.html': 'text/html; charset=utf-8' };

export interface GuestServerOptions {
  port: number; host?: string; publicOrigin: string; uiDir: string; runtime: Runtime | null; send: (m: FromListener) => void;
  uid?: number; gid?: number;
}

export async function startGuestServer(o: GuestServerOptions) {
  const shares = new Map<string, Live>();
  const strangers = new Bucket(30, 0.5); // wrong links / unknown shares from anywhere: slows down scanners
  const secureCookie = o.publicOrigin.startsWith('https://');
  const uid = o.uid ?? process.getuid?.() ?? 1000;
  const gid = o.gid ?? process.getgid?.() ?? 1000;
  const ev = (s: Live, kind: GuestEventKind, extra: { path?: string; detail?: string; bytes?: number } = {}) => o.send({ t: 'event', id: s.id, kind, ...extra });

  const send = (res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(code, { ...SECURITY_HEADERS, 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify(body));
  };
  const notFound = (res: ServerResponse) => send(res, 404, { error: 'not found' });
  const sameOrigin = (req: IncomingMessage) => {
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return false;
    return req.headers.origin === o.publicOrigin;
  };
  const cookieOf = (req: IncomingMessage): string | null => {
    for (const part of (req.headers.cookie ?? '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === 'ccg') return v.join('='); }
    return null;
  };
  const authed = (s: Live, req: IncomingMessage) => { const c = cookieOf(req); return !!c && !!s.sessionHash && c.length < 200 && eqHash(c, s.sessionHash); };
  const alive = (s: Live) => Date.now() < s.expiresAt;
  const readBody = (req: IncomingMessage) => new Promise<unknown>((resolve, reject) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > LIMITS.maxBody) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });

  const serveFile = (res: ServerResponse, file: string, cache: string) => {
    if (!existsSync(file) || !statSync(file).isFile()) return notFound(res);
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': cache });
    res.end(readFileSync(file));
  };

  const killTerm = (s: Live, why: string) => {
    if (!s.term) return;
    const t = s.term; s.term = null;
    try { t.proc.kill(); } catch { /* gone */ }
    if (o.runtime) killContainer(o.runtime, t.name);
    for (const ws of s.sockets) wsSend(ws, { t: 'term.exit', code: null, reason: why });
  };
  const wsSend = (ws: WebSocket, m: unknown) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const blocked = (s: Live, detail: string, path?: string) => ev(s, 'blocked', { detail, path });

  const pathFail = (s: Live, res: ServerResponse, e: unknown, path: string) => {
    if (!(e instanceof PathError)) return send(res, 500, { error: 'something went wrong' });
    if (e.code === 'escape' || e.code === 'forbidden') { blocked(s, e.message, path.slice(0, 300)); return send(res, 403, { error: e.message }); }
    if (e.code === 'missing') return send(res, 404, { error: e.message });
    if (e.code === 'too-large') return send(res, 413, { error: e.message });
    return send(res, 400, { error: e.message });
  };

  const checkQuota = (s: Live) => {
    if (s.overQuota) return;
    const used = folderBytes(s.work);
    if (used > s.baseBytes + s.limits.diskMb * 1024 * 1024) {
      s.overQuota = true;
      killTerm(s, 'over the disk space limit');
      blocked(s, `went over the ${s.limits.diskMb} MB disk space limit: terminal stopped, saving turned off`);
      for (const ws of s.sockets) wsSend(ws, { t: 'notice', text: 'This share went over its disk space limit, so the terminal stopped and saving is off.' });
    }
  };

  async function api(s: Live, req: IncomingMessage, res: ServerResponse, rest: string[], url: URL) {
    const route = `${req.method} ${rest.join('/')}`;
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    if (write && !sameOrigin(req)) return send(res, 403, { error: 'cross-site request refused' });
    if (!write && req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, { error: 'cross-site request refused' });
    if (!s.api.take()) return send(res, 429, { error: 'slow down' });

    if (route === 'POST api/join') {
      const b = z.object({ token: z.string().max(200), code: z.string().max(40) }).safeParse(await readBody(req).catch(() => null));
      if (!b.success) return send(res, 400, { error: 'bad request' });
      if (s.joined) return send(res, 410, { error: 'This invite was already used.' });
      if (s.burned) return send(res, 410, { error: 'This invite no longer works. Ask for a new one.' });
      if (!eqHash(b.data.token, s.inviteHash)) { strangers.take(); return send(res, 401, { error: 'This invite link is not valid.' }); }
      if (!eqHash(normCode(b.data.code), s.codeHash)) {
        s.failedCodes++;
        if (s.failedCodes >= LIMITS.maxCodeTries) { s.burned = true; ev(s, 'alert', { detail: `the one-time code was typed wrong ${s.failedCodes} times, so the invite was switched off` }); return send(res, 410, { error: 'Too many wrong codes. This invite no longer works.' }); }
        return send(res, 401, { error: `Wrong code. ${LIMITS.maxCodeTries - s.failedCodes} tries left.` });
      }
      if (s.pending?.status === 'pending') return send(res, 409, { error: 'Already waiting for the owner.' });
      const joinId = randomBytes(18).toString('base64url');
      const timer = setTimeout(() => { if (s.pending?.joinId === joinId && s.pending.status === 'pending') { s.pending.status = 'denied'; s.burned = true; } }, LIMITS.joinWaitMs);
      timer.unref();
      if (s.pending) clearTimeout(s.pending.timer);
      s.pending = { joinId, status: 'pending', claimed: false, timer };
      const agent = String(req.headers['user-agent'] ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 120);
      o.send({ t: 'join', id: s.id, joinId, agent });
      return send(res, 202, { joinId });
    }
    if (req.method === 'GET' && rest[0] === 'api' && rest[1] === 'join' && rest[2] && rest.length === 3) {
      const p = s.pending;
      const id = rest[2];
      if (!p || id.length !== p.joinId.length || !timingSafeEqual(Buffer.from(id), Buffer.from(p.joinId))) return notFound(res);
      if (p.status !== 'approved') return send(res, 200, { status: p.status });
      if (p.claimed) return send(res, 200, { status: 'approved' });
      p.claimed = true;
      const session = randomBytes(32).toString('base64url');
      s.sessionHash = sha256(session);
      const maxAge = Math.max(1, Math.floor((s.expiresAt - Date.now()) / 1000));
      return send(res, 200, { status: 'approved' }, { 'set-cookie': `ccg=${session}; Path=/g/${s.id}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}` });
    }

    // everything below needs the guest's session
    if (!authed(s, req)) return send(res, 401, { error: 'not signed in' });
    const may = (need: ShareMode) => SHARE_MODE_RANK[s.mode] >= SHARE_MODE_RANK[need];
    switch (route) {
      case 'GET api/me':
        return send(res, 200, { guest: s.guest, projectName: s.projectName, mode: s.mode, expiresAt: s.expiresAt, terminal: !!o.runtime && s.mode === 'edit+run' });
      case 'GET api/tree':
        return send(res, 200, listTree(s.work));
      case 'GET api/file': {
        const path = url.searchParams.get('path') ?? '';
        if (!s.reads.take()) { blocked(s, 'opened files too fast (rate limit)', path.slice(0, 300)); return send(res, 429, { error: 'Too many files opened too quickly. Wait a moment.' }); }
        try {
          const r = readInside(s.work, path, 2 * 1024 * 1024);
          const head = r.data.subarray(0, 8000);
          const text = r.data.toString('utf8');
          const binary = head.includes(0) || text.includes('\uFFFD');
          ev(s, 'open', { path });
          const now = Date.now();
          s.readLog.set(path, now);
          for (const [p, at] of s.readLog) if (now - at > LIMITS.bulkWindowMs) s.readLog.delete(p);
          if (s.readLog.size >= LIMITS.bulkReadFiles && now - s.lastBulkAlert > LIMITS.bulkWindowMs) {
            s.lastBulkAlert = now;
            ev(s, 'alert', { detail: `opened ${s.readLog.size} different files in 10 minutes (possible bulk copying)` });
          }
          return send(res, 200, binary ? { path, binary: true, size: r.size } : { path, binary: false, size: r.size, content: text });
        } catch (e) { return pathFail(s, res, e, path); }
      }
      case 'PUT api/file': {
        const b = z.object({ path: z.string().max(1024), content: z.string().max(LIMITS.maxFileBytes), create: z.boolean().default(false) }).safeParse(await readBody(req).catch(() => null));
        if (!b.success) return send(res, 400, { error: 'bad request (files are limited to 1 MB)' });
        if (!may('edit')) { blocked(s, 'tried to change a file without permission', b.data.path.slice(0, 300)); return send(res, 403, { error: 'You can only look at files in this share.' }); }
        if (s.overQuota) return send(res, 507, { error: 'This share is over its disk space limit.' });
        if (!s.writes.take()) return send(res, 429, { error: 'Too many saves too quickly. Wait a moment.' });
        try {
          const data = Buffer.from(b.data.content, 'utf8');
          const r = writeInside(s.work, b.data.path, data, b.data.create ? 'only' : 'either');
          ev(s, r.created ? 'create' : 'save', { path: b.data.path, bytes: data.length });
          checkQuota(s);
          return send(res, 200, { ok: true, created: r.created });
        } catch (e) { return pathFail(s, res, e, b.data.path); }
      }
      case 'DELETE api/file': {
        const path = url.searchParams.get('path') ?? '';
        if (!may('edit')) { blocked(s, 'tried to delete a file without permission', path.slice(0, 300)); return send(res, 403, { error: 'You can only look at files in this share.' }); }
        if (!s.writes.take()) return send(res, 429, { error: 'Too many changes too quickly. Wait a moment.' });
        try { removeInside(s.work, path); ev(s, 'delete', { path }); return send(res, 200, { ok: true }); }
        catch (e) { return pathFail(s, res, e, path); }
      }
      case 'POST api/leave':
        o.send({ t: 'leave', id: s.id });
        return send(res, 200, { ok: true });
      default:
        return notFound(res);
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://guest.invalid');
      const parts = url.pathname.split('/');
      // only /g/... exists here; the owner's app, API and sockets are not part of this process at all
      if (parts[1] !== 'g' || !parts[2]) return notFound(res);
      if (parts[2] === 'assets') {
        const name = parts[3] ?? '';
        if (req.method !== 'GET' || parts.length !== 4 || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(name)) return notFound(res);
        return serveFile(res, join(o.uiDir, 'assets', name), 'public, max-age=31536000, immutable');
      }
      const s = shares.get(parts[2]);
      if (!s || !alive(s)) return send(res, strangers.take() ? 404 : 429, { error: 'This share does not exist or has ended.' });
      const rest = parts.slice(3);
      if (rest.length === 0 || (rest.length === 1 && rest[0] === '')) {
        if (req.method !== 'GET') return notFound(res);
        return serveFile(res, join(o.uiDir, 'guest.html'), 'no-store');
      }
      if (rest[0] !== 'api') return notFound(res);
      await api(s, req, res, rest, url);
    })().catch(() => { if (!res.headersSent) send(res, 500, { error: 'something went wrong' }); else res.end(); });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  // ---- WebSocket: terminal and live notices ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const parts = new URL(req.url ?? '/', 'http://guest.invalid').pathname.split('/');
    const s = parts[1] === 'g' && parts[2] ? shares.get(parts[2]) : undefined;
    const refuse = (code: number) => { socket.write(`HTTP/1.1 ${code} No\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!s || parts[3] !== 'ws' || parts.length !== 4 || !alive(s)) return refuse(404);
    if (req.headers.origin !== o.publicOrigin) return refuse(403);
    if (!authed(s, req)) return refuse(401);
    if (s.sockets.size >= LIMITS.wsPerShare) return refuse(429);
    wss.handleUpgrade(req, socket, head, (ws) => onSocket(s, ws));
  });

  function onSocket(s: Live, ws: WebSocket) {
    s.sockets.add(ws);
    const bucket = new Bucket(400, 200);
    wsSend(ws, { t: 'hello', mode: s.mode, expiresAt: s.expiresAt, terminal: !!o.runtime && s.mode === 'edit+run' });
    ws.on('close', () => s.sockets.delete(ws));
    ws.on('message', (raw) => {
      if (!bucket.take()) return;
      let m: { t?: string; data?: unknown; cols?: unknown; rows?: unknown };
      try { m = JSON.parse(String(raw)) as typeof m; } catch { return; }
      const size = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : d);
      switch (m.t) {
        case 'term.open': openTerm(s, ws, size(m.cols, 20, 400, 80), size(m.rows, 5, 200, 24)); break;
        case 'term.input': if (typeof m.data === 'string' && m.data.length <= 16_384 && s.term) { s.term.proc.write(m.data); trackCommand(s, m.data); } break;
        case 'term.resize': if (s.term) { try { s.term.proc.resize(size(m.cols, 20, 400, 80), size(m.rows, 5, 200, 24)); } catch { /* exited */ } } break;
        case 'term.close': if (s.term) { killTerm(s, 'closed'); ev(s, 'terminal', { detail: 'closed the terminal' }); } break;
        default: break;
      }
    });
  }

  function openTerm(s: Live, ws: WebSocket, cols: number, rows: number) {
    if (s.mode !== 'edit+run') { blocked(s, 'tried to open a terminal without permission'); return wsSend(ws, { t: 'notice', text: 'Your role in this share has no terminal.' }); }
    if (!o.runtime) return wsSend(ws, { t: 'notice', text: 'There is no sandbox (Docker or Podman) on this PC, so the terminal is off.' });
    if (s.overQuota) return wsSend(ws, { t: 'notice', text: 'This share is over its disk space limit.' });
    if (s.term) { wsSend(ws, { t: 'term.data', data: s.term.ring }); return; }
    const name = `ccpocket-${s.id}-t${++s.termSeq}`;
    let proc: pty.IPty;
    try {
      const args = runArgs(o.runtime, {
        name, shareId: s.id, image: s.image, mounts: [{ src: s.work, dst: '/work', readOnly: false }], workdir: '/work',
        entrypoint: '/bin/sh', cmd: TERMINAL_CMD, tty: true, limits: s.limits, uid, gid,
      });
      // the container client runs from a neutral folder, never from inside the copy
      proc = pty.spawn(o.runtime.bin, args, { name: 'xterm-256color', cols, rows, cwd: tmpdir(), env: clientEnv() });
    } catch (e) { return wsSend(ws, { t: 'notice', text: `Could not start the terminal: ${(e as Error).message}` }); }
    const term: Term = { proc, name, line: '', esc: false, ring: '' };
    s.term = term;
    ev(s, 'terminal', { detail: 'opened a terminal (sandboxed)' });
    let budget = LIMITS.termOutBytesPerSec; let windowStart = Date.now(); let warned = false;
    let buf = ''; let timer: NodeJS.Timeout | null = null;
    const flush = () => { timer = null; if (!buf) return; for (const w of s.sockets) wsSend(w, { t: 'term.data', data: buf }); buf = ''; };
    proc.onData((d) => {
      const now = Date.now();
      if (now - windowStart >= 1000) { windowStart = now; budget = LIMITS.termOutBytesPerSec; warned = false; }
      budget -= d.length;
      if (budget < 0) { if (!warned) { warned = true; buf += '\r\n[ccpocket: output too fast, some was skipped]\r\n'; } }
      else buf += d;
      term.ring = (term.ring + d).slice(-64 * 1024);
      if (!timer) timer = setTimeout(flush, 16);
    });
    proc.onExit(({ exitCode }) => {
      if (timer) { clearTimeout(timer); flush(); }
      if (s.term === term) { s.term = null; for (const w of s.sockets) wsSend(w, { t: 'term.exit', code: exitCode ?? null }); }
    });
  }

  /** Best-effort log of the commands a guest types (Enter ends one). Hidden tricks are possible; see docs/guest-sharing.md. */
  function trackCommand(s: Live, data: string) {
    const t = s.term; if (!t) return;
    for (const ch of data) {
      if (t.esc) { if (/[A-Za-z~]/.test(ch)) t.esc = false; continue; }
      if (ch === '\x1b') { t.esc = true; continue; }
      if (ch === '\r' || ch === '\n') { const cmd = t.line.trim(); t.line = ''; if (cmd) ev(s, 'command', { detail: cmd.slice(0, 300) }); continue; }
      if (ch === '\x7f' || ch === '\b') { t.line = t.line.slice(0, -1); continue; }
      if (ch === '\x03' || ch === '\x15') { t.line = ''; continue; }
      if (ch >= ' ' && t.line.length < 500) t.line += ch;
    }
  }

  const clientEnv = () => {
    const e: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', TERM: 'xterm-256color' };
    for (const k of ['HOME', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'XDG_RUNTIME_DIR', 'CONTAINER_HOST']) { const v = process.env[k]; if (v) e[k] = v; }
    return e;
  };

  function endShare(id: string, reason: string) {
    const s = shares.get(id);
    if (!s) { o.send({ t: 'share.ended', id }); return; }
    shares.delete(id);
    s.sessionHash = null; // revoke: the cookie stops working at once
    if (s.pending) clearTimeout(s.pending.timer);
    if (s.quotaTimer) clearInterval(s.quotaTimer);
    killTerm(s, 'share ended');
    if (o.runtime) killShareContainers(o.runtime, id);
    for (const ws of s.sockets) { wsSend(ws, { t: 'ended', reason }); ws.close(4001, 'ended'); }
    o.send({ t: 'share.ended', id });
  }

  function handle(raw: unknown) {
    const p = ToListener.safeParse(raw);
    if (!p.success) return;
    const m = p.data;
    switch (m.t) {
      case 'share.add': {
        if (shares.has(m.share.id)) return;
        const s: Live = {
          ...m.share, limits: { ...DEFAULT_LIMITS, ...m.share.limits },
          failedCodes: 0, burned: false, joined: false, overQuota: false, pending: null, sessionHash: null, sockets: new Set(), term: null, termSeq: 0,
          reads: new Bucket(30, LIMITS.readsPerMin / 60), writes: new Bucket(60, LIMITS.writesPerMin / 60), api: new Bucket(200, LIMITS.apiPerMin / 60),
          readLog: new Map(), lastBulkAlert: 0, baseBytes: folderBytes(m.share.work), quotaTimer: null,
        };
        // fail closed on our own when the time is up, even if the agent's end request is late (the PC slept)
        s.quotaTimer = setInterval(() => { if (!alive(s)) { endShare(s.id, 'time is up'); return; } if (s.term) checkQuota(s); }, LIMITS.sweepMs);
        s.quotaTimer.unref();
        shares.set(s.id, s);
        return;
      }
      case 'share.mode': {
        const s = shares.get(m.id); if (!s) return;
        s.mode = m.mode;
        if (m.mode !== 'edit+run') killTerm(s, 'role changed');
        for (const ws of s.sockets) wsSend(ws, { t: 'mode', mode: m.mode, terminal: !!o.runtime && m.mode === 'edit+run' });
        return;
      }
      case 'share.end': return endShare(m.id, m.reason);
      case 'join.decision': {
        const s = shares.get(m.id);
        if (!s?.pending || s.pending.joinId !== m.joinId || s.pending.status !== 'pending') return;
        clearTimeout(s.pending.timer);
        s.pending.status = m.approve ? 'approved' : 'denied';
        if (m.approve) s.joined = true; else s.burned = true;
        return;
      }
      case 'stop': for (const id of [...shares.keys()]) endShare(id, 'stopped'); return;
    }
  }

  await new Promise<void>((r) => server.listen(o.port, o.host ?? '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    port, handle,
    close: () => new Promise<void>((r) => { for (const id of [...shares.keys()]) endShare(id, 'stopped'); wss.clients.forEach((c) => c.terminate()); server.close(() => r()); }),
  };
}
