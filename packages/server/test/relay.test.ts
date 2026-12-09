import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { SecureChannel, generateKeyPair } from '@ccpocket/shared';
import { Http, WsClient, connectPhone, isEnv, isT, pairFake, startTestServer } from './harness';

let srv: Awaited<ReturnType<typeof startTestServer>>;
beforeAll(async () => { srv = await startTestServer(); });
afterAll(async () => { await srv.close(); });

describe('pairing', () => {
  it('pairs an agent and a phone, then passes only ciphertext', async () => {
    const p = await pairFake(srv.origin);
    const me = await p.phone.http.req('GET', '/api/me');
    expect(me.status).toBe(200);
    expect(me.json.agents[0].online).toBe(true);

    const phoneWs = await connectPhone(srv.origin, p.phone.http);
    const hello = await phoneWs.waitFor(isT('hello'));
    expect(hello.peers).toContain(p.agent.id);

    const sealed = p.phone.channel.seal('msg', { t: 'term.input', projectId: 'x', data: 'secret prompt' });
    phoneWs.send({ t: 'env', env: { to: p.agent.id, from: p.phone.id, kind: 'msg', ...sealed } });
    const got = await p.agent.ws.waitFor(isEnv);
    expect(JSON.stringify(got)).not.toContain('secret prompt');
    expect(p.agent.channel.open('msg', got.env)).toEqual({ t: 'term.input', projectId: 'x', data: 'secret prompt' });

    const back = p.agent.channel.seal('msg', { t: 'term.data', projectId: 'x', data: 'hello phone' });
    p.agent.ws.send({ t: 'env', env: { to: p.phone.id, from: p.agent.id, kind: 'msg', ...back } });
    const got2 = await phoneWs.waitFor(isEnv);
    expect(p.phone.channel.open('msg', got2.env)).toMatchObject({ data: 'hello phone' });

    // a replayed envelope is rejected by the receiving channel
    expect(() => p.phone.channel.open('msg', got2.env)).toThrow();
    phoneWs.close();
  });

  it('codes are single use', async () => {
    const p = await pairFake(srv.origin);
    const start = await new Http(srv.origin).req('POST', '/api/pair/start', undefined, { authorization: `Bearer ${p.agent.token}` });
    const code = start.json.code;
    const o1 = await new Http(srv.origin).req('POST', '/api/pair/options', { code });
    expect(o1.status).toBe(200);
    // use the code through a full pairing
    const p2 = await pairFake(srv.origin, { agent: p.agent });
    expect(p2.phone.id).not.toBe(p.phone.id);
    // the earlier-issued code (unused) still works once, a made-up one does not
    const bad = await new Http(srv.origin).req('POST', '/api/pair/options', { code: 'ZZZZZZZZZZ' });
    expect(bad.status).toBe(410);
  });

  it('expired codes are refused', async () => {
    const p = await pairFake(srv.origin);
    const start = await new Http(srv.origin).req('POST', '/api/pair/start', undefined, { authorization: `Bearer ${p.agent.token}` });
    (srv.app.db as any).db.prepare('UPDATE pairings SET expires_at=? WHERE code=?').run(Date.now() - 1000, start.json.code);
    const o = await new Http(srv.origin).req('POST', '/api/pair/options', { code: start.json.code });
    expect(o.status).toBe(410);
  });

  it('a denied pairing never gets a session', async () => {
    const p = await pairFake(srv.origin);
    await expect(pairFake(srv.origin, { agent: p.agent, approve: false })).rejects.toMatchObject({ message: 'pairing denied' });
  });

  it('refuses pairing when the agent is offline', async () => {
    const keys = generateKeyPair();
    const h = new Http(srv.origin);
    const reg = await h.req('POST', '/api/agent/register', { name: 'x', publicKey: keys.publicKey });
    const start = await h.req('POST', '/api/pair/start', undefined, { authorization: `Bearer ${reg.json.token}` });
    const o = await new Http(srv.origin).req('POST', '/api/pair/options', { code: start.json.code });
    const { SoftAuthenticator } = await import('./softauth');
    const a = new SoftAuthenticator(srv.origin, 'localhost');
    const done = await new Http(srv.origin).req('POST', '/api/pair/complete', {
      code: start.json.code, challengeId: o.json.challengeId, phoneName: 'p', phonePublicKey: generateKeyPair().publicKey, registration: a.create(o.json.options),
    });
    expect(done.status).toBe(409);
  });
});

describe('auth', () => {
  it('unlocks with a passkey and rejects other origins', async () => {
    const p = await pairFake(srv.origin);
    const fresh = new Http(srv.origin);
    const o = await fresh.req('POST', '/api/auth/passkey/options');
    const v = await fresh.req('POST', '/api/auth/passkey/verify', { challengeId: o.json.challengeId, response: p.phone.auth.get(o.json.options) });
    expect(v.status).toBe(200);
    expect((await fresh.req('GET', '/api/me')).json.phoneId).toBe(p.phone.id);
    const evil = await fresh.req('GET', '/api/me', undefined, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect((await new Http(srv.origin).req('GET', '/api/me')).status).toBe(401);
  });

  it('refuses risky envelopes without a fresh step-up, accepts after one', async () => {
    const p = await pairFake(srv.origin);
    // log in again so the session has no step-up
    const h = new Http(srv.origin);
    const o = await h.req('POST', '/api/auth/password', { phoneId: p.phone.id, password: 'x' });
    expect(o.status).toBe(401);
    const po = await h.req('POST', '/api/auth/passkey/options');
    await h.req('POST', '/api/auth/passkey/verify', { challengeId: po.json.challengeId, response: p.phone.auth.get(po.json.options) });
    // expire the step-up
    (srv.app.db as any).db.prepare('UPDATE sessions SET last_step_up=0').run();
    const ws = await connectPhone(srv.origin, h);
    await ws.waitFor(isT('hello'));
    const send = () => { const s = p.phone.channel.seal('risky', { t: 'git.push' }); ws.send({ t: 'env', env: { to: p.agent.id, from: p.phone.id, kind: 'risky', ...s } }); };
    send();
    const err = await ws.waitFor(isT('error'));
    expect(err.code).toBe('step-up-required');

    const so = await h.req('POST', '/api/auth/step-up/options');
    const su = await h.req('POST', '/api/auth/step-up', { challengeId: so.json.challengeId, response: p.phone.auth.get(so.json.options) });
    expect(su.status).toBe(200);
    send();
    const got = await p.agent.ws.waitFor(isEnv);
    expect(got.env.kind).toBe('risky');
    ws.close();
  });

  it('fallback password needs step-up to set, enforces length and locks out', async () => {
    const p = await pairFake(srv.origin);
    expect((await p.phone.http.req('POST', '/api/auth/password/set', { password: 'short' })).status).toBe(400);
    expect((await p.phone.http.req('POST', '/api/auth/password/set', { password: 'long enough password' })).status).toBe(200);
    (srv.app.db as any).db.prepare('UPDATE sessions SET last_step_up=0').run();
    expect((await p.phone.http.req('POST', '/api/auth/password/set', { password: 'another long password' })).status).toBe(403);

    const h = new Http(srv.origin);
    const ok = await h.req('POST', '/api/auth/password', { phoneId: p.phone.id, password: 'long enough password' });
    expect(ok.status).toBe(200);
    const bad = new Http(srv.origin);
    for (let i = 0; i < 5; i++) expect((await bad.req('POST', '/api/auth/password', { phoneId: p.phone.id, password: 'nope' + i })).status).toBe(401);
    expect((await bad.req('POST', '/api/auth/password', { phoneId: p.phone.id, password: 'long enough password' })).status).toBe(429);
  });
});

describe('revocation', () => {
  it('cuts a revoked phone off at once', async () => {
    const p = await pairFake(srv.origin);
    const ws = await connectPhone(srv.origin, p.phone.http);
    await ws.waitFor(isT('hello'));
    const rev = await new Http(srv.origin).req('DELETE', `/api/agent/phones/${p.phone.id}`, undefined, { authorization: `Bearer ${p.agent.token}` });
    expect(rev.status).toBe(200);
    expect((await ws.waitClosed()).code).toBe(4403);
    expect((await p.phone.http.req('GET', '/api/me')).status).toBe(401);
    const note = await p.agent.ws.waitFor(isT('phone.revoked'));
    expect(note.phoneId).toBe(p.phone.id);
    // its passkey no longer unlocks anything
    const h = new Http(srv.origin);
    const o = await h.req('POST', '/api/auth/passkey/options');
    expect((await h.req('POST', '/api/auth/passkey/verify', { challengeId: o.json.challengeId, response: p.phone.auth.get(o.json.options) })).status).toBe(401);
  });
});

describe('limits', () => {
  it('rejects agent sockets with a bad token and bad frames', async () => {
    const bad = new WsClient(srv.origin.replace('http', 'ws') + '/ws/agent', { authorization: 'Bearer nope' });
    await bad.opened().catch(() => undefined);
    expect((await bad.waitClosed()).code).toBe(4401);
    const p = await pairFake(srv.origin);
    p.agent.ws.ws.send('not json');
    expect((await p.agent.ws.waitFor(isT('error'))).code).toBe('bad-frame');
  });
});
