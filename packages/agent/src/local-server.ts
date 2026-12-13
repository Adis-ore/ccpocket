import { createServer, type IncomingMessage, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { ShareMode, buildPairUrl } from '@ccpocket/shared';
import type { Agent } from './agent.js';
import { relayHttp } from './relay-client.js';

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Local API for hooks, the VS Code extension and the CLI. Listens on 127.0.0.1 only; token on every request. */
export async function startLocalServer(agent: Agent, token: string, onStop: () => void): Promise<{ port: number; close: () => Promise<void> }> {
  let port = 0;
  const hostOk = (req: IncomingMessage) => { const h = req.headers.host ?? ''; return h === `127.0.0.1:${port}` || h === `localhost:${port}`; };
  const authed = (req: IncomingMessage) => {
    const t = (req.headers.authorization ?? '').replace(/^Bearer /, '') || String(req.headers['x-ccpocket-token'] ?? '');
    return !req.headers.origin && hostOk(req) && safeEq(t, token); // no Origin: browsers (and DNS rebinding) are refused
  };
  const readBody = (req: IncomingMessage) => new Promise<unknown>((res, rej) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > 1_000_000) { rej(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { res(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { rej(new Error('bad json')); } });
    req.on('error', rej);
  });

  const server: Server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!authed(req)) return send(401, { error: 'unauthorized' });
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      const body = req.method === 'POST' ? await readBody(req) : {};
      if (req.method === 'POST' && url.pathname.startsWith('/hook/')) {
        // Claude Code may change a field's shape between versions; turn odd values into text instead of dropping the event.
        const s = z.unknown().transform((v): string | undefined => (v == null ? undefined : (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 64 * 1024))).optional();
        const payload = z.object({
          cwd: s, message: s, notification_type: s, transcript_path: s, error: s, error_details: s, last_assistant_message: s,
        }).parse(body);
        return send(200, agent.onHook(url.pathname.slice(6), payload));
      }
      switch (`${req.method} ${url.pathname}`) {
        case 'GET /status':
          return send(200, {
            agentId: agent.device.agentId, name: agent.device.name, relayUrl: agent.device.relayUrl, relayConnected: agent.relay.connected,
            projects: agent.projects(), phones: agent.trustedPhones(), pid: process.pid,
          });
        case 'GET /projects': return send(200, { projects: agent.projects(), recent: agent.recent() });
        case 'POST /projects/add': { const b = z.object({ path: z.string() }).parse(body); return send(200, agent.addSaved(b.path)); }
        case 'POST /projects/remove': { const b = z.object({ path: z.string() }).parse(body); return send(200, { ok: agent.removeSaved(b.path) }); }
        case 'POST /devices/forget': { const b = z.object({ id: z.string() }).parse(body); agent.forgetPhone(b.id); return send(200, { ok: true }); }
        case 'POST /pair/start': {
          const r = await relayHttp<{ code: string; expiresAt: number }>(agent.device.relayUrl, 'POST', '/api/pair/start', { token: agent.device.token, body: undefined });
          return send(200, { code: r.code, expiresAt: r.expiresAt, url: buildPairUrl(agent.config.publicUrl ?? agent.device.relayUrl, { code: r.code, agentPublicKey: agent.device.publicKey }) });
        }
        case 'GET /pair/pending': {
          // long poll: resolve with the next phone waiting for approval
          const wait = Math.min(Number(url.searchParams.get('wait') ?? 25), 55) * 1000;
          const first = [...agent.pending.values()][0];
          if (first) return send(200, { pending: first });
          const got = await new Promise<unknown>((resolve) => {
            const t = setTimeout(() => { agent.off('pair.request', on); resolve(null); }, wait);
            const on = (p: unknown) => { clearTimeout(t); resolve(p); };
            agent.once('pair.request', on);
            req.on('close', () => { clearTimeout(t); agent.off('pair.request', on); });
          });
          return send(200, { pending: got });
        }
        case 'POST /pair/decide': { const b = z.object({ pairingId: z.string(), approve: z.boolean() }).parse(body); return send(200, { ok: agent.decidePair(b.pairingId, b.approve) }); }
        // ---- guest sharing (CLI) ----
        case 'GET /shares': return send(200, { shares: agent.shares.list(), active: agent.shares.activeIds(), joins: agent.shares.pendingJoins() });
        case 'POST /shares/start': { const b = z.object({ id: z.string().max(40) }).parse(body); return send(200, await agent.shares.start(b.id)); }
        case 'POST /shares/end': { const b = z.object({ id: z.string().max(40) }).parse(body); await agent.shares.end(b.id, 'ended on your PC'); return send(200, { ok: true }); }
        case 'POST /shares/role': { const b = z.object({ id: z.string().max(40), mode: ShareMode }).parse(body); return send(200, agent.shares.setMode(b.id, b.mode, 'on your PC')); }
        case 'POST /shares/decide': { const b = z.object({ joinId: z.string().max(64), approve: z.boolean() }).parse(body); return send(200, { ok: agent.shares.decide(b.joinId, b.approve, 'on your PC') }); }
        case 'GET /shares/watch': {
          // long poll for `ccpocket share watch`: new events and join requests of one share
          const id = url.searchParams.get('id') ?? '';
          const since = Number(url.searchParams.get('since') ?? 0);
          const wait = Math.min(Number(url.searchParams.get('wait') ?? 25), 55) * 1000;
          const now = () => ({ events: agent.shares.events(id, since), joins: agent.shares.pendingJoins(id), active: agent.shares.activeIds().includes(id) });
          let r = now();
          if (!r.events.length && r.active) {
            await new Promise<void>((resolve) => {
              const done = () => { clearTimeout(t); agent.shares.off('event', onEv); agent.shares.off('join', onEv); resolve(); };
              const onEv = (e: { shareId: string }) => { if (e.shareId === id) done(); };
              const t = setTimeout(done, wait);
              agent.shares.on('event', onEv); agent.shares.on('join', onEv);
              req.on('close', done);
            });
            r = now();
          }
          return send(200, r);
        }
        case 'POST /panic': return send(200, await agent.panic('ccpocket panic on your PC'));
        case 'POST /rotate': return send(200, await agent.rotate());
        case 'POST /stop': send(200, { ok: true }); setTimeout(onStop, 50); return;
        default: return send(404, { error: 'not found' });
      }
    } catch (e) {
      return send(400, { error: (e as Error).message });
    }
  });

  // VS Code extension: one WebSocket, messages describe its windows.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  let connSeq = 0;
  server.on('upgrade', (req, socket, head) => {
    if (!authed(req) || !req.url?.startsWith('/ext')) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const prefix = `ext${++connSeq}:`;
      ws.on('message', (data) => {
        try {
          const m = z.discriminatedUnion('t', [
            z.object({ t: z.literal('window'), id: z.string().max(100), folders: z.array(z.string().max(4096)).max(50), focused: z.boolean() }),
            z.object({ t: z.literal('window.close'), id: z.string().max(100) }),
          ]).parse(JSON.parse(data.toString()));
          if (m.t === 'window') agent.setWindow(prefix + m.id, m.folders, m.focused); else agent.dropWindow(prefix + m.id);
        } catch { /* ignore malformed */ }
      });
      ws.on('close', () => agent.dropWindowsWithPrefix(prefix));
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
  return { port, close: () => new Promise<void>((r) => { wss.clients.forEach((c) => c.terminate()); server.close(() => r()); }) };
}
