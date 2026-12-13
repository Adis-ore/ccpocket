import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-guest-')));
process.env.CCPOCKET_HOME = join(tmp, 'home');
const { startGuestServer, sha256, normCode, newInviteCode, LIMITS } = await import('../src/guest-server');
const { DEFAULT_LIMITS } = await import('../src/sandbox');
type FromListener = import('../src/guest-server').FromListener;
type ShareMode = import('@ccpocket/shared').ShareMode;

const ui = join(tmp, 'ui');
const outside = join(tmp, 'outside.txt');
let srv: Awaited<ReturnType<typeof startGuestServer>>;
let base = '';
const fromListener: FromListener[] = [];
let n = 0;

/** A fake agent: adds shares, records what the listener reports, and answers join requests. */
function addShare(mode: ShareMode, over: Partial<{ expiresAt: number }> = {}) {
  const id = `s${(++n).toString(16).padStart(12, '0')}`;
  const work = join(tmp, 'home', 'shares', id, 'work');
  mkdirSync(join(work, 'src'), { recursive: true });
  mkdirSync(join(work, '.git'), { recursive: true });
  writeFileSync(join(work, 'src', 'app.ts'), 'export const x = 1;\n');
  writeFileSync(join(work, '.git', 'config'), '[core]\n');
  const token = `tok-${id}`; const code = newInviteCode();
  srv.handle({ t: 'share.add', share: { id, guest: 'Sam', projectName: 'demo', mode, expiresAt: over.expiresAt ?? Date.now() + 3600_000, work, inviteHash: sha256(token), codeHash: sha256(normCode(code)), image: '', limits: DEFAULT_LIMITS } });
  return { id, token, code, work };
}
const events = (id: string, kind?: string) => fromListener.filter((m) => 'id' in m && m.id === id && (!kind || (m.t === 'event' && m.kind === kind)));
const wait = async (pred: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };

class Guest {
  cookie = '';
  constructor(public id: string, public origin = base) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}/g/${this.id}${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { origin: this.origin } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
    });
    const sc = res.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0]!;
    const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text, headers: res.headers };
  }
  /** join with the link token and the code; the fake agent approves (or not) */
  async join(token: string, code: string, approve = true) {
    const r = await this.req('POST', '/api/join', { token, code });
    if (r.status !== 202) return r;
    await wait(() => fromListener.some((m) => m.t === 'join' && m.joinId === r.json.joinId));
    srv.handle({ t: 'join.decision', id: this.id, joinId: r.json.joinId, approve });
    return this.req('GET', `/api/join/${r.json.joinId}`);
  }
}
async function joined(mode: ShareMode) { const s = addShare(mode); const g = new Guest(s.id); const r = await g.join(s.token, s.code); expect(r.json).toEqual({ status: 'approved' }); return { ...s, g }; }

beforeAll(async () => {
  mkdirSync(join(ui, 'assets'), { recursive: true });
  writeFileSync(join(ui, 'guest.html'), '<!doctype html><title>guest</title>');
  writeFileSync(join(ui, 'assets', 'app-1.js'), 'console.log(1)');
  writeFileSync(outside, 'OWNER SECRET');
  srv = await startGuestServer({ port: 0, publicOrigin: 'http://placeholder', uiDir: ui, runtime: null, send: (m) => fromListener.push(m) });
  base = `http://127.0.0.1:${srv.port}`;
  await srv.close();
  // restart on the same port now that we know the origin
  srv = await startGuestServer({ port: Number(new URL(base).port), publicOrigin: base, uiDir: ui, runtime: null, send: (m) => fromListener.push(m) });
});
afterAll(async () => { await srv.close(); rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { LIMITS.bulkReadFiles = 40; });

describe('only guest endpoints exist', () => {
  it('every owner path is 404 here', async () => {
    for (const p of ['/', '/app', '/pair', '/api/me', '/api/pair/start', '/api/auth/passkey/options', '/api/devices', '/status', '/hook/Stop', '/projects', '/sw.js', '/g', '/g/']) {
      expect((await fetch(base + p)).status, p).toBe(404);
    }
    for (const p of ['/api/agent/register', '/pair/start', '/stop', '/panic']) expect((await fetch(base + p, { method: 'POST' })).status, p).toBe(404);
  });
  it('owner WebSockets are refused', async () => {
    for (const p of ['/ws/phone', '/ws/agent', '/ext']) {
      const code = await new Promise<string>((r) => { const ws = new WebSocket(base.replace('http', 'ws') + p); ws.on('unexpected-response', (_q, res) => r(String(res.statusCode))); ws.on('open', () => r('open')); ws.on('error', () => r('error')); });
      expect(['404', 'error'], p).toContain(code);
    }
  });
  it('no download or zip endpoints', async () => {
    const { id, g } = await joined('edit');
    for (const p of ['/api/download', '/api/zip', '/api/archive', '/api/export', '/api/files']) expect((await g.req('GET', p)).status, p).toBe(404);
    void id;
  });
  it('security headers on every response', async () => {
    const s = addShare('read-only');
    const r = await new Guest(s.id).req('GET', '/');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toMatch(/script-src 'self'/);
    expect(r.headers.get('content-security-policy')).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.headers.get('permissions-policy')).toMatch(/camera=\(\)/);
    expect((await fetch(`${base}/g/assets/app-1.js`)).status).toBe(200);
    expect((await fetch(`${base}/g/assets/..%2Fguest.html`)).status).toBe(404);
    expect((await fetch(`${base}/g/assets/x/../../guest.html`)).status).toBe(404);
  });
});

describe('joining', () => {
  it('needs the link token, the one-time code and the owner\'s yes; the code works once', async () => {
    const s = addShare('edit');
    const g = new Guest(s.id);
    expect((await g.req('GET', '/api/tree')).status).toBe(401);
    expect((await g.req('POST', '/api/join', { token: 'wrong', code: s.code })).status).toBe(401);
    const wrong = await g.req('POST', '/api/join', { token: s.token, code: 'AAAA-AAAA' });
    expect(wrong.status).toBe(401); expect(wrong.json.error).toMatch(/4 tries left/);
    const r = await g.req('POST', '/api/join', { token: s.token, code: s.code.toLowerCase().replace('-', ' ') });
    expect(r.status).toBe(202);
    expect((await g.req('GET', `/api/join/${r.json.joinId}`)).json).toEqual({ status: 'pending' });
    expect((await g.req('GET', '/api/join/not-the-id')).status).toBe(404);
    srv.handle({ t: 'join.decision', id: s.id, joinId: r.json.joinId, approve: true });
    const ok = await g.req('GET', `/api/join/${r.json.joinId}`);
    expect(ok.json).toEqual({ status: 'approved' });
    expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Strict/);
    expect(ok.headers.get('set-cookie')).toMatch(new RegExp(`Path=/g/${s.id}`));
    expect((await g.req('GET', '/api/me')).json).toMatchObject({ guest: 'Sam', mode: 'edit' });
    // nobody else gets a session from the same join, and the invite cannot be used again
    const other = new Guest(s.id);
    expect((await other.req('GET', `/api/join/${r.json.joinId}`)).headers.get('set-cookie')).toBeNull();
    expect((await other.req('POST', '/api/join', { token: s.token, code: s.code })).status).toBe(410);
  });
  it('five wrong codes switch the invite off and alert the owner', async () => {
    const s = addShare('edit'); const g = new Guest(s.id);
    for (let i = 0; i < 5; i++) await g.req('POST', '/api/join', { token: s.token, code: 'ZZZZ-ZZZZ' });
    expect((await g.req('POST', '/api/join', { token: s.token, code: s.code })).status).toBe(410);
    expect(events(s.id, 'alert').length).toBe(1);
  });
  it('a "no" from the owner burns the invite', async () => {
    const s = addShare('edit'); const g = new Guest(s.id);
    expect((await g.join(s.token, s.code, false)).json).toEqual({ status: 'denied' });
    expect((await g.req('GET', '/api/tree')).status).toBe(401);
    expect((await g.req('POST', '/api/join', { token: s.token, code: s.code })).status).toBe(410);
  });
  it('cross-site requests are refused', async () => {
    const s = addShare('edit');
    expect((await new Guest(s.id, 'https://evil.example').req('POST', '/api/join', { token: s.token, code: s.code })).status).toBe(403);
    expect((await new Guest(s.id).req('POST', '/api/join', { token: s.token, code: s.code }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await new Guest(s.id).req('GET', '/api/tree', undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
});

describe('roles', () => {
  it('read-only: look, but no saving, deleting or terminal (and the owner hears about tries)', async () => {
    const { id, g } = await joined('read-only');
    expect((await g.req('GET', '/api/tree')).json.entries.map((e: { path: string }) => e.path)).toEqual(['src', 'src/app.ts']);
    expect((await g.req('GET', '/api/file?path=src/app.ts')).json.content).toContain('x = 1');
    expect((await g.req('PUT', '/api/file', { path: 'src/app.ts', content: 'hacked' })).status).toBe(403);
    expect((await g.req('DELETE', '/api/file?path=src/app.ts')).status).toBe(403);
    expect(events(id, 'blocked').length).toBe(2);
    const ws = new WebSocket(`${base.replace('http', 'ws')}/g/${id}/ws`, { headers: { origin: base, cookie: g.cookie } });
    const msgs: any[] = []; ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ t: 'term.open', cols: 80, rows: 24 }));
    await wait(() => msgs.some((m) => m.t === 'notice'));
    expect(msgs.find((m) => m.t === 'notice').text).toMatch(/no terminal/);
    ws.close();
  });
  it('edit: saves, creates, deletes inside the copy; everything is reported', async () => {
    const { id, g, work } = await joined('edit');
    expect((await g.req('PUT', '/api/file', { path: 'src/app.ts', content: 'export const x = 2;\n' })).json).toEqual({ ok: true, created: false });
    expect(readFileSync(join(work, 'src/app.ts'), 'utf8')).toBe('export const x = 2;\n');
    expect((await g.req('PUT', '/api/file', { path: 'src/new/b.ts', content: 'b', create: true })).json).toEqual({ ok: true, created: true });
    expect((await g.req('PUT', '/api/file', { path: 'src/new/b.ts', content: 'b', create: true })).status).toBe(400);
    expect((await g.req('DELETE', '/api/file?path=src/new/b.ts')).status).toBe(200);
    expect(events(id).filter((m) => m.t === 'event').map((m) => m.t === 'event' && m.kind)).toEqual(['save', 'create', 'delete']);
    expect((await g.req('PUT', '/api/file', { path: 'big.txt', content: 'x'.repeat(1024 * 1024 + 10) })).status).toBe(400);
    // still no terminal for edit
  });
  it('path tricks are refused and reported', async () => {
    const { id, g, work } = await joined('edit');
    symlinkSync(outside, join(work, 'planted-link'));
    expect((await g.req('GET', '/api/file?path=../../../../outside.txt')).status).toBe(403);
    expect((await g.req('GET', '/api/file?path=planted-link')).status).toBe(403);
    expect((await g.req('GET', '/api/file?path=.git/config')).status).toBe(403);
    expect((await g.req('PUT', '/api/file', { path: 'planted-link', content: 'pwned' })).status).toBe(403);
    expect((await g.req('PUT', '/api/file', { path: '.git/hooks/pre-commit', content: 'x' })).status).toBe(403);
    expect((await g.req('PUT', '/api/file', { path: '/etc/x', content: 'x' })).status).toBe(403);
    expect(readFileSync(outside, 'utf8')).toBe('OWNER SECRET');
    expect(events(id, 'blocked').length).toBe(6);
  });
  it('a session for one share opens nothing in another', async () => {
    const a = await joined('edit');
    const b = await joined('edit');
    const intruder = new Guest(b.id); intruder.cookie = a.g.cookie;
    expect((await intruder.req('GET', '/api/tree')).status).toBe(401);
    expect((await intruder.req('PUT', '/api/file', { path: 'x', content: 'x' })).status).toBe(401);
  });
  it('the owner can lower (or raise) a role while the guest is in; it applies at once', async () => {
    const { id, g } = await joined('edit');
    srv.handle({ t: 'share.mode', id, mode: 'read-only' });
    expect((await g.req('PUT', '/api/file', { path: 'src/app.ts', content: 'x' })).status).toBe(403);
    srv.handle({ t: 'share.mode', id, mode: 'edit' });
    expect((await g.req('PUT', '/api/file', { path: 'src/app.ts', content: 'x' })).status).toBe(200);
  });
});

describe('limits and alerts', () => {
  it('reading many files raises an alert; reading too fast is slowed down', async () => {
    LIMITS.bulkReadFiles = 5;
    const { id, g, work } = await joined('read-only');
    for (let i = 0; i < 8; i++) writeFileSync(join(work, `f${i}.txt`), String(i));
    for (let i = 0; i < 8; i++) expect((await g.req('GET', `/api/file?path=f${i}.txt`)).status).toBe(200);
    expect(events(id, 'alert').length).toBe(1);
    let limited = false;
    for (let i = 0; i < 40 && !limited; i++) limited = (await g.req('GET', '/api/file?path=f0.txt')).status === 429;
    expect(limited).toBe(true);
  });
});

describe('ending', () => {
  it('revokes the guest at once: API and socket stop working', async () => {
    const { id, g } = await joined('edit');
    const ws = new WebSocket(`${base.replace('http', 'ws')}/g/${id}/ws`, { headers: { origin: base, cookie: g.cookie } });
    const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
    await new Promise((r) => ws.on('open', r));
    srv.handle({ t: 'share.end', id, reason: 'test' });
    expect(await closed).toBe(4001);
    expect((await g.req('GET', '/api/tree')).status).toBe(404);
    expect(fromListener.some((m) => m.t === 'share.ended' && m.id === id)).toBe(true);
  });
  it('an expired share is gone even before the agent ends it', async () => {
    const s = addShare('edit', { expiresAt: Date.now() - 1 });
    expect((await new Guest(s.id).req('POST', '/api/join', { token: s.token, code: s.code })).status).toBe(404);
  });
  it('when the time is up the listener cuts an open guest off by itself (the agent may be late after a sleep)', async () => {
    LIMITS.sweepMs = 50;
    try {
      const s = addShare('edit', { expiresAt: Date.now() + 1500 });
      const g = new Guest(s.id);
      expect((await g.join(s.token, s.code)).json).toEqual({ status: 'approved' });
      const ws = new WebSocket(`${base.replace('http', 'ws')}/g/${s.id}/ws`, { headers: { origin: base, cookie: g.cookie } });
      const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
      await new Promise((r) => ws.on('open', r));
      expect(await closed).toBe(4001);
      expect(fromListener.some((m) => m.t === 'share.ended' && m.id === s.id)).toBe(true);
      expect((await g.req('GET', '/api/tree')).status).toBe(404);
    } finally { LIMITS.sweepMs = 10_000; }
  });
  it('sockets need the right origin and a session', async () => {
    const { id, g } = await joined('edit');
    for (const headers of [{ origin: 'https://evil.example', cookie: g.cookie }, { origin: base }, { cookie: g.cookie }]) {
      const code = await new Promise<string>((r) => { const ws = new WebSocket(`${base.replace('http', 'ws')}/g/${id}/ws`, { headers }); ws.on('unexpected-response', (_q, res) => r(String(res.statusCode))); ws.on('open', () => r('open')); ws.on('error', () => r('error')); });
      expect(code).not.toBe('open');
    }
  });
  it('the guest can leave', async () => {
    const { id, g } = await joined('read-only');
    expect((await g.req('POST', '/api/leave')).status).toBe(200);
    expect(fromListener.some((m) => m.t === 'leave' && m.id === id)).toBe(true);
  });
});
