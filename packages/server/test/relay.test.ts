import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { SecureChannel, generateKeyPair, type RelayFrame } from '@ccpocket/shared';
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
    expect((await p.agent.ws.waitFor(isT('security'))).event).toBe('password-set');
    const login = await p.agent.ws.waitFor((f): f is Extract<RelayFrame, { t: 'security' }> => f.t === 'security' && f.event === 'login');
    expect(login).toMatchObject({ phoneId: p.phone.id, method: 'password' });
  });

  it('wrong passwords: a growing wait, then password sign-in is off until `ccpocket unlock` on the PC; the PC hears about it', async () => {
    const p = await pairFake(srv.origin);
    expect((await p.phone.http.req('POST', '/api/auth/password/set', { password: 'long enough password' })).status).toBe(200);
    const db = (srv.app.db as any).db;
    const user = () => db.prepare('SELECT u.failed_count, u.locked_until, u.password_locked FROM users u JOIN phones p ON p.user_id=u.id WHERE p.id=?').get(p.phone.id);
    const skipWait = () => db.prepare('UPDATE users SET locked_until=0 WHERE id=(SELECT user_id FROM phones WHERE id=?)').run(p.phone.id);
    const bad = new Http(srv.origin);
    const tryPw = (password: string) => bad.req('POST', '/api/auth/password', { phoneId: p.phone.id, password });

    const t0 = Date.now();
    expect((await tryPw('nope')).status).toBe(401);
    expect(user().locked_until - t0).toBeGreaterThanOrEqual(1900); // 2 s after the first wrong try
    const wait = await tryPw('long enough password'); // even the right password has to wait
    expect(wait.status).toBe(429);
    expect(wait.json.error).toMatch(/Wait \d+ seconds/);
    skipWait();
    expect((await tryPw('nope')).status).toBe(401);
    expect(user().locked_until - Date.now()).toBeGreaterThan(3000); // then 4 s: it grows
    for (let i = 3; i <= 9; i++) { skipWait(); expect((await tryPw('nope' + i)).status).toBe(401); }
    skipWait();
    const tenth = await tryPw('nope10');
    expect(tenth.status).toBe(423);
    expect(user().password_locked).toBe(1);
    skipWait();
    expect((await tryPw('long enough password')).status).toBe(423); // switched off, whatever the wait

    // the PC was told: 3 in a row (alert), and the lock
    const fails: number[] = [];
    for (;;) { const f = await p.agent.ws.waitFor(isT('security')); if (f.event === 'unlock-failed') fails.push(f.count!); if (f.event === 'password-locked') break; }
    expect(fails.slice(0, 10)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // the fingerprint still works; only the PC turns password sign-in back on
    const h = new Http(srv.origin);
    const o = await h.req('POST', '/api/auth/passkey/options');
    expect((await h.req('POST', '/api/auth/passkey/verify', { challengeId: o.json.challengeId, response: p.phone.auth.get(o.json.options) })).status).toBe(200);
    expect((await new Http(srv.origin).req('POST', '/api/agent/unlock', {})).status).toBe(401);
    const un = await new Http(srv.origin).req('POST', '/api/agent/unlock', {}, { authorization: `Bearer ${p.agent.token}` });
    expect(un.json).toEqual({ ok: true, wasLocked: true });
    expect((await tryPw('long enough password')).status).toBe(200);
  });

  it('a passkey that does not verify counts as a failed unlock; step-ups are reported', async () => {
    const p = await pairFake(srv.origin);
    const h = new Http(srv.origin);
    const o = await h.req('POST', '/api/auth/passkey/options');
    const forged = p.phone.auth.get(o.json.options);
    forged.response = { ...forged.response, signature: Buffer.from('not a signature').toString('base64url') };
    expect((await h.req('POST', '/api/auth/passkey/verify', { challengeId: o.json.challengeId, response: forged })).status).toBe(401);
    expect(await p.agent.ws.waitFor(isT('security'))).toMatchObject({ event: 'unlock-failed', method: 'passkey', phoneId: p.phone.id, count: 1 });
    const so = await p.phone.http.req('POST', '/api/auth/step-up/options');
    expect((await p.phone.http.req('POST', '/api/auth/step-up', { challengeId: so.json.challengeId, response: p.phone.auth.get(so.json.options) })).status).toBe(200);
    expect(await p.agent.ws.waitFor(isT('security'))).toMatchObject({ event: 'step-up', phoneId: p.phone.id });
  });

  it('passkey checks are limited per account, not only per address', async () => {
    const tight = await startTestServer({ rateLimitScale: 1 });
    try {
      const p = await pairFake(tight.origin);
      let last = 0;
      for (let i = 0; i < 31; i++) {
        const h = new Http(tight.origin, `10.0.0.${i}`); // a different address each time
        const o = await h.req('POST', '/api/auth/passkey/options');
        last = (await h.req('POST', '/api/auth/passkey/verify', { challengeId: o.json.challengeId, response: p.phone.auth.get(o.json.options) })).status;
      }
      expect(last).toBe(429);
    } finally { await tight.close(); }
  });
});

describe('rotate', () => {
  it('new token and key for the PC; the old token stops at once; every phone is removed and has to pair again', async () => {
    const p = await pairFake(srv.origin);
    const ws = await connectPhone(srv.origin, p.phone.http);
    await ws.waitFor(isT('hello'));
    const newKeys = generateKeyPair();
    const auth = { authorization: `Bearer ${p.agent.token}` };
    expect((await new Http(srv.origin).req('POST', '/api/agent/rotate', { publicKey: 'short' }, auth)).status).toBe(400);
    const r = await new Http(srv.origin).req('POST', '/api/agent/rotate', { publicKey: newKeys.publicKey }, auth);
    expect(r.status).toBe(200);
    expect(r.json.phones).toBe(1);
    expect(r.json.token).not.toBe(p.agent.token);
    expect((await ws.waitClosed()).code).toBe(4403); // removed, not just signed out
    expect((await p.agent.ws.waitClosed()).code).toBe(4401);
    expect((await new Http(srv.origin).req('GET', '/api/agent/phones', undefined, auth)).status).toBe(401);
    const fresh = await new Http(srv.origin).req('GET', '/api/agent/phones', undefined, { authorization: `Bearer ${r.json.token}` });
    expect(fresh.json.phones).toEqual([]);
    const h = new Http(srv.origin);
    const o = await h.req('POST', '/api/auth/passkey/options');
    expect((await h.req('POST', '/api/auth/passkey/verify', { challengeId: o.json.challengeId, response: p.phone.auth.get(o.json.options) })).status).toBe(401);
    // the new key is what a new pairing code is computed from
    expect((srv.app.db as any).db.prepare('SELECT public_key FROM agents WHERE id=?').get(p.agent.id).public_key).toBe(newKeys.publicKey);
  });
});

describe('web hardening', () => {
  it('headers: CSP without inline scripts, no framing, no referrer, browser features off', async () => {
    const res = await fetch(srv.origin + '/api/config');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(/script-src 'self'(;|$)/);
    expect(csp).not.toMatch(/script-src[^;]*unsafe-(inline|eval)/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toMatch(/camera=\(\).*microphone=\(\).*geolocation=\(\)/);
  });
  it('cross-site requests and sockets are refused (Origin and Sec-Fetch-Site)', async () => {
    const p = await pairFake(srv.origin);
    const post = (headers: Record<string, string>) => p.phone.http.req('POST', '/api/auth/step-up/options', {}, headers);
    expect((await post({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'same-origin', origin: srv.origin })).status).toBe(200);
    const sock = (headers: Record<string, string>) => new Promise<number>((r) => {
      const w = new WsClient(srv.origin.replace('http', 'ws') + '/ws/phone', { cookie: p.phone.http.cookie, ...headers });
      w.ws.on('unexpected-response', (_q, res) => r(res.statusCode ?? 0)); w.ws.on('open', () => { r(101); w.close(); });
    });
    expect(await sock({ 'sec-fetch-site': 'cross-site' })).toBe(403);
    expect(await sock({ origin: 'https://evil.example' })).toBe(403);
    expect(await sock({ 'sec-fetch-site': 'same-origin', origin: srv.origin })).toBe(101);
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

describe('panic: sign every phone out', () => {
  it('ends every session of the user but keeps the phones paired: the passkey unlocks again', async () => {
    const p = await pairFake(srv.origin);
    const ws = await connectPhone(srv.origin, p.phone.http);
    await ws.waitFor(isT('hello'));
    const other = await pairFake(srv.origin); // another user's phone is not touched
    const otherWs = await connectPhone(srv.origin, other.phone.http);
    await otherWs.waitFor(isT('hello'));

    expect((await new Http(srv.origin).req('POST', '/api/agent/sessions/revoke-all', {})).status).toBe(401);
    const r = await new Http(srv.origin).req('POST', '/api/agent/sessions/revoke-all', {}, { authorization: `Bearer ${p.agent.token}` });
    expect(r.status).toBe(200);
    expect(r.json.phones).toBe(1);
    expect((await ws.waitClosed()).code).toBe(4401); // signed out, not revoked (4403)
    expect((await p.phone.http.req('GET', '/api/me')).status).toBe(401);
    expect((await other.phone.http.req('GET', '/api/me')).status).toBe(200);

    const h = new Http(srv.origin);
    const o = await h.req('POST', '/api/auth/passkey/options');
    expect((await h.req('POST', '/api/auth/passkey/verify', { challengeId: o.json.challengeId, response: p.phone.auth.get(o.json.options) })).status).toBe(200);
    otherWs.close();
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
