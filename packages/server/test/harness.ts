import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import WebSocket from 'ws';
import { createApp, type App } from '../src/app';
import type { ServerConfig } from '../src/config';
import { generateKeyPair, RelayFrame, SecureChannel, fingerprintCode } from '@ccpocket/shared';
import { SoftAuthenticator } from './softauth';

export async function freePort(): Promise<number> {
  return new Promise((res) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
}

export async function startTestServer(over: Partial<ServerConfig> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ccp-srv-'));
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const cfg: ServerConfig = {
    port, host: '127.0.0.1', origin, rpId: 'localhost', sessionSecret: 'test-secret', databasePath: join(dir, 'db.sqlite'),
    maxAgentsPerUser: 5, maxPhonesPerUser: 10, logLevel: 'silent', rateLimitScale: 100, trustProxy: 'loopback', webDist: join(dir, 'none'), ...over,
  };
  const app = await createApp(cfg);
  await app.start();
  return { app, cfg, origin, close: async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); } };
}

export class Http {
  cookie = '';
  /** ip: pretend to come from this address, as a local proxy (Tailscale Serve) would report it */
  constructor(public origin: string, public ip?: string) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(this.origin + path, {
      method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}), ...(this.ip ? { 'x-forwarded-for': this.ip } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) { const c = sc.split(';')[0]!; this.cookie = c.endsWith('=') ? '' : c; }
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json };
  }
}

export class WsClient {
  frames: RelayFrame[] = [];
  closed: { code: number } | null = null;
  private waiters: Array<() => void> = [];
  ws: WebSocket;
  constructor(url: string, headers: Record<string, string>) {
    this.ws = new WebSocket(url, { headers });
    this.ws.on('message', (d) => { this.frames.push(JSON.parse(d.toString())); this.waiters.splice(0).forEach((w) => w()); });
    this.ws.on('close', (code) => { this.closed = { code }; this.waiters.splice(0).forEach((w) => w()); });
    this.ws.on('error', () => undefined);
  }
  opened() { return new Promise<void>((res, rej) => { this.ws.once('open', () => res()); this.ws.once('close', () => rej(new Error('closed'))); }); }
  async waitFor<T extends RelayFrame>(pred: (f: RelayFrame) => f is T, ms = 3000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const f = this.frames.find(pred);
      if (f) { this.frames.splice(this.frames.indexOf(f), 1); return f; }
      if (Date.now() > end) throw new Error('timeout waiting for frame');
      await new Promise<void>((r) => { this.waiters.push(r); setTimeout(r, 100); });
    }
  }
  async waitClosed(ms = 3000) {
    const end = Date.now() + ms;
    while (!this.closed) { if (Date.now() > end) throw new Error('not closed'); await new Promise<void>((r) => { this.waiters.push(r); setTimeout(r, 50); }); }
    return this.closed;
  }
  send(f: RelayFrame) { this.ws.send(JSON.stringify(f)); }
  close() { this.ws.close(); }
}

export const isEnv = (f: RelayFrame): f is Extract<RelayFrame, { t: 'env' }> => f.t === 'env';
export const isT = <K extends RelayFrame['t']>(t: K) => (f: RelayFrame): f is Extract<RelayFrame, { t: K }> => f.t === t;

export interface Pairing {
  agent: { id: string; token: string; keys: ReturnType<typeof generateKeyPair>; ws: WsClient; http: Http; channel: SecureChannel };
  phone: { id: string; keys: ReturnType<typeof generateKeyPair>; http: Http; auth: SoftAuthenticator; ws?: WsClient; channel: SecureChannel };
}

/** Pair a fake agent and fake phone through the real HTTP API. */
export async function pairFake(origin: string, opts: { agent?: Pairing['agent']; approve?: boolean; name?: string } = {}): Promise<Pairing> {
  let agent = opts.agent;
  if (!agent) {
    const keys = generateKeyPair();
    const http = new Http(origin);
    const reg = await http.req('POST', '/api/agent/register', { name: 'test-pc', publicKey: keys.publicKey });
    const ws = new WsClient(origin.replace('http', 'ws') + '/ws/agent', { authorization: `Bearer ${reg.json.token}` });
    await ws.opened();
    agent = { id: reg.json.agentId, token: reg.json.token, keys, ws, http, channel: undefined as never };
  }
  const start = await new Http(origin).req('POST', '/api/pair/start', undefined, { authorization: `Bearer ${agent.token}` });
  const code: string = start.json.code;
  const http = new Http(origin);
  const auth = new SoftAuthenticator(origin, 'localhost');
  const phoneKeys = generateKeyPair();
  const o = await http.req('POST', '/api/pair/options', { code });
  const done = await http.req('POST', '/api/pair/complete', {
    code, challengeId: o.json.challengeId, phoneName: opts.name ?? 'Pixel 7', phonePublicKey: phoneKeys.publicKey,
    registration: auth.create(o.json.options),
  });
  if (done.status !== 200) throw Object.assign(new Error('complete failed ' + JSON.stringify(done.json)), { status: done.status });
  const req = await agent.ws.waitFor(isT('pair.request'));
  if (req.code !== fingerprintCode(agent.keys.publicKey, phoneKeys.publicKey)) throw new Error('code mismatch');
  agent.ws.send({ t: 'pair.decision', pairingId: req.pairingId, approve: opts.approve ?? true });
  let status = 'pending';
  for (let i = 0; i < 40 && status === 'pending'; i++) {
    const s = await http.req('POST', '/api/pair/status', { pairingId: done.json.pairingId, claim: done.json.claim });
    status = s.json.status;
    if (status === 'pending') await new Promise((r) => setTimeout(r, 50));
  }
  if (status !== 'approved') throw Object.assign(new Error('pairing ' + status), { status });
  agent.channel = new SecureChannel(agent.keys.secretKey, phoneKeys.publicKey);
  return {
    agent,
    phone: { id: done.json.phoneId, keys: phoneKeys, http, auth, channel: new SecureChannel(phoneKeys.secretKey, agent.keys.publicKey) },
  };
}

export async function connectPhone(origin: string, http: Http) {
  const ws = new WsClient(origin.replace('http', 'ws') + '/ws/phone', { cookie: http.cookie, origin });
  await ws.opened();
  return ws;
}
export type { App };
