import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createECDH, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer as httpsServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Http, pairFake, startTestServer } from './harness';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // the stand-in push service uses a self-signed cert
let srv: Awaited<ReturnType<typeof startTestServer>>;
let push: Server; let pushPort = 0;
const hits: { url: string; auth: string; size: number }[] = [];

beforeAll(async () => {
  srv = await startTestServer();
  const dir = mkdtempSync(join(tmpdir(), 'ccp-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  push = httpsServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
    let n = 0; req.on('data', (c: Buffer) => { n += c.length; });
    req.on('end', () => { hits.push({ url: req.url ?? '', auth: String(req.headers.authorization ?? ''), size: n }); res.writeHead(201); res.end(); });
  });
  await new Promise<void>((r) => push.listen(0, '127.0.0.1', r));
  pushPort = (push.address() as { port: number }).port;
});
afterAll(async () => { push.close(); await srv.close(); });

const subscription = () => {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  return { endpoint: `https://localhost:${pushPort}/push/${randomBytes(4).toString('hex')}`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
};
const waitHits = async (n: number) => { for (let i = 0; i < 60 && hits.length < n; i++) await new Promise((r) => setTimeout(r, 50)); };

describe('web push', () => {
  it('an agent notify event becomes an encrypted web push, and revoke deletes the subscription', async () => {
    const p = await pairFake(srv.origin);
    expect((await p.phone.http.req('POST', '/api/push/subscribe', { subscription: subscription() })).status).toBe(200);
    expect((await new Http(srv.origin).req('POST', '/api/push/subscribe', { subscription: subscription() })).status).toBe(401);

    const before = hits.length;
    p.agent.ws.send({ t: 'notify', title: 'ccpocket', body: 'Claude finished in api-server', projectId: 'abc' });
    await waitHits(before + 1);
    expect(hits.length).toBe(before + 1);
    expect(hits.at(-1)!.auth).toMatch(/^vapid /); // signed with the server's VAPID key
    expect(hits.at(-1)!.size).toBeGreaterThan(20); // payload is encrypted for the phone's key

    await new Http(srv.origin).req('DELETE', `/api/agent/phones/${p.phone.id}`, undefined, { authorization: `Bearer ${p.agent.token}` });
    const mid = hits.length;
    p.agent.ws.send({ t: 'notify', title: 'ccpocket', body: 'again' });
    await new Promise((r) => setTimeout(r, 500));
    expect(hits.length).toBe(mid); // revoked: nothing is sent
  });
  it('rejects malformed subscriptions', async () => {
    const p = await pairFake(srv.origin);
    expect((await p.phone.http.req('POST', '/api/push/subscribe', { subscription: { endpoint: 'nope', keys: {} } })).status).toBe(400);
  });
});
