import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPair } from '@ccpocket/shared';
import { Http, startTestServer } from '../../server/test/harness';
import { SoftAuthenticator } from '../../server/test/softauth';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-sec-')));
process.env.CCPOCKET_HOME = join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude');
process.env.CCPOCKET_CLAUDE_SETTINGS = join(tmp, 'claude', 'settings.json');

const { verifyAudit } = await import('../src/audit');
const { redactSecrets } = await import('../src/service');
const { applyUpdate, checkUpdate, verifyProvenance } = await import('../src/update');
type Run = import('../src/update').Run;

let srv: Awaited<ReturnType<typeof startTestServer>>;
let agent: import('../src/agent').Agent;
const auditEvents = () => verifyAudit().entries.map((e) => e.event);
const waitFor = async (pred: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 25)); } };

/** Pair a soft phone with the running agent; returns its signed-in HTTP client. */
async function pairPhone(name = 'Pixel 7') {
  const { relayHttp } = await import('../src/relay-client');
  const start = await relayHttp<{ code: string }>(srv.origin, 'POST', '/api/pair/start', { token: agent.device.token });
  const http = new Http(srv.origin);
  const auth = new SoftAuthenticator(srv.origin, 'localhost');
  const keys = generateKeyPair();
  const o = await http.req('POST', '/api/pair/options', { code: start.code });
  const asked = new Promise<{ pairingId: string }>((res) => agent.once('pair.request', res));
  const done = await http.req('POST', '/api/pair/complete', { code: start.code, challengeId: o.json.challengeId, phoneName: name, phonePublicKey: keys.publicKey, registration: auth.create(o.json.options) });
  agent.decidePair((await asked).pairingId, true);
  for (let i = 0; i < 40; i++) { const s = await http.req('POST', '/api/pair/status', { pairingId: done.json.pairingId, claim: done.json.claim }); if (s.json.status === 'approved') break; await new Promise((r) => setTimeout(r, 50)); }
  return { http, auth, phoneId: done.json.phoneId as string };
}

beforeAll(async () => {
  srv = await startTestServer();
  const { ensureDevice } = await import('../src/setup');
  const { loadConfig } = await import('../src/store');
  const { Agent } = await import('../src/agent');
  const device = await ensureDevice(srv.origin, 'test-pc');
  const noop = () => undefined;
  agent = new Agent(device, loadConfig(), { info: noop, warn: noop, error: noop, debug: noop });
  agent.start();
  await waitFor(() => agent.relay.connected);
});
afterAll(async () => { await agent.stop(); await srv.close(); rmSync(tmp, { recursive: true, force: true }); });

describe('sign-in events from the relay', () => {
  it('logins, step-ups and wrong passwords go to the audit log; 3 failures in a row, a lock and a password change raise alerts', async () => {
    const alerts = vi.spyOn(agent, 'alert');
    const p = await pairPhone();
    expect((await p.http.req('POST', '/api/auth/password/set', { password: 'long enough password' })).status).toBe(200);
    await waitFor(() => alerts.mock.calls.some(([k]) => k === 'credential-changed'));
    expect(alerts.mock.calls.find(([k]) => k === 'credential-changed')![1]).toMatch(/password was changed on Pixel 7/);

    const db = (srv.app.db as any).db;
    const skipWait = () => db.prepare('UPDATE users SET locked_until=0').run();
    const bad = new Http(srv.origin);
    for (let i = 1; i <= 3; i++) { skipWait(); expect((await bad.req('POST', '/api/auth/password', { phoneId: p.phoneId, password: `nope${i}` })).status).toBe(401); }
    await waitFor(() => alerts.mock.calls.some(([k]) => k === 'unlock-failed'));
    expect(alerts.mock.calls.filter(([k]) => k === 'unlock-failed')).toHaveLength(1); // once at 3, not on every try
    expect(alerts.mock.calls.find(([k]) => k === 'unlock-failed')![1]).toMatch(/3 failed unlock attempts in a row on Pixel 7/);

    for (let i = 4; i <= 10; i++) { skipWait(); await bad.req('POST', '/api/auth/password', { phoneId: p.phoneId, password: `nope${i}` }); }
    await waitFor(() => alerts.mock.calls.some(([, t]) => /switched off/.test(String(t))));
    expect(alerts.mock.calls.find(([, t]) => /switched off/.test(String(t)))![1]).toMatch(/ccpocket unlock/);

    const so = await p.http.req('POST', '/api/auth/step-up/options');
    expect((await p.http.req('POST', '/api/auth/step-up', { challengeId: so.json.challengeId, response: p.auth.get(so.json.options) })).status).toBe(200);
    await waitFor(() => auditEvents().includes('phone.step-up'));
    const ev = auditEvents();
    for (const e of ['pair.approve', 'phone.password-set', 'phone.unlock-failed', 'phone.password-locked', 'phone.step-up']) expect(ev, e).toContain(e);
    expect(verifyAudit().ok).toBe(true);

    // `ccpocket unlock` (what the command calls): password sign-in works again
    const { relayHttp } = await import('../src/relay-client');
    expect(await relayHttp(srv.origin, 'POST', '/api/agent/unlock', { token: agent.device.token, body: {} })).toEqual({ ok: true, wasLocked: true });
    expect((await new Http(srv.origin).req('POST', '/api/auth/password', { phoneId: p.phoneId, password: 'long enough password' })).status).toBe(200);
    alerts.mockRestore();
  });
});

describe('ccpocket rotate', () => {
  it('new keys and token, saved; the old token is dead; phones are removed; the agent reconnects with the new token', async () => {
    const p = await pairPhone('Old phone');
    const before = { token: agent.device.token, publicKey: agent.device.publicKey, secretKey: agent.device.secretKey, phones: agent.device.phones.length };
    expect(before.phones).toBeGreaterThanOrEqual(1);
    const r = await agent.rotate();
    expect(r.phones).toBe(before.phones);
    expect(agent.device.token).not.toBe(before.token);
    expect(agent.device.publicKey).not.toBe(before.publicKey);
    expect(agent.device.phones).toEqual([]);
    const saved = JSON.parse(readFileSync(join(tmp, 'home', 'device.json'), 'utf8'));
    expect(saved.token).toBe(agent.device.token);
    expect(saved.secretKey).toBe(agent.device.secretKey);
    expect(saved.phones).toEqual([]);
    const { relayHttp } = await import('../src/relay-client');
    await expect(relayHttp(srv.origin, 'GET', '/api/agent/phones', { token: before.token })).rejects.toThrow(/bad agent token/);
    expect((await p.http.req('GET', '/api/me')).status).toBe(401);
    await waitFor(() => agent.relay.connected, 10_000);
    // a new phone pairs with the new key
    const fresh = await pairPhone('New phone');
    expect(agent.device.phones.map((x) => x.name)).toEqual(['New phone']);
    expect((await fresh.http.req('GET', '/api/me')).status).toBe(200);
    expect(auditEvents()).toContain('rotate');
  });
  it('when the relay cannot be reached nothing changes', async () => {
    const { rotateDevice } = await import('../src/setup');
    const d = { ...agent.device, relayUrl: 'http://127.0.0.1:1' };
    await expect(rotateDevice(d)).rejects.toThrow();
    expect(JSON.parse(readFileSync(join(tmp, 'home', 'device.json'), 'utf8')).token).toBe(agent.device.token);
  });
});

describe('secrets stay out of logs', () => {
  it('every secret value in a log line is replaced', () => {
    const tok = 'tok_0123456789abcdefghij'; const key = 'c2VjcmV0LWtleS0wMTIzNDU2Nzg5YWJjZGVm';
    expect(redactSecrets(`relay said: bad token ${tok}; key=${key}; again ${tok}`, [tok, key, 'short'])).toBe('relay said: bad token [secret]; key=[secret]; again [secret]');
    expect(redactSecrets('nothing here', [tok])).toBe('nothing here');
  });
  it('the audit log never stores secret-looking fields', async () => {
    const { appendAudit } = await import('../src/audit');
    appendAudit('test.secret', { token: 'abc', password: 'x', sessionId: 'y', apiKey: 'z', ok: 1 });
    const e = verifyAudit().entries.at(-1)!;
    expect(e.event).toBe('test.secret');
    expect(e.detail).toEqual({ ok: 1 });
  });
});

describe('ccpocket update', () => {
  const fake = (answers: Record<string, { status?: number; stdout?: string; stderr?: string }>) => {
    const calls: string[] = [];
    const run: Run = (cmd, args) => {
      const line = [cmd, ...args].join(' ');
      calls.push(line);
      const hit = Object.entries(answers).find(([k]) => line.startsWith(k));
      return { status: hit?.[1].status ?? 0, stdout: hit?.[1].stdout ?? '', stderr: hit?.[1].stderr ?? '' };
    };
    return { run, calls };
  };
  const ATT = JSON.stringify({ url: 'https://registry.npmjs.org/-/npm/v1/attestations/ccpocket@1.2.0', provenance: { predicateType: 'https://slsa.dev/provenance/v1' } });

  it('npm: shows where the release notes are and which exact version it would install', () => {
    const { run } = fake({ 'npm view ccpocket version': { stdout: '1.2.0\n' } });
    const c = checkUpdate({ kind: 'npm' }, run, '1.1.0');
    expect(c).toMatchObject({ available: 1, version: '1.2.0' });
    expect(c.changes[0]).toMatch(/releases\/tag\/v1\.2\.0/);
    expect(checkUpdate({ kind: 'npm' }, fake({ 'npm view ccpocket version': { stdout: '1.1.0' } }).run, '1.1.0').available).toBe(0);
    expect(checkUpdate({ kind: 'npm' }, fake({ 'npm view ccpocket version': { stdout: '<html>' } }).run, '1.1.0').available).toBe(0);
  });
  it('source checkout: the changelog is the list of new commits', () => {
    const { run } = fake({ 'git rev-list': { stdout: '2\n' }, 'git log': { stdout: 'abc1234 Fix the thing\ndef5678 Add the other thing\n' } });
    const c = checkUpdate({ kind: 'git', root: tmp }, run);
    expect(c.available).toBe(2);
    expect(c.changes).toEqual(['abc1234 Fix the thing', 'def5678 Add the other thing']);
  });
  it('refuses a version without npm provenance, and one whose signatures npm cannot verify; never installs it', () => {
    const none = fake({ 'npm view ccpocket@1.2.0 dist.attestations': { stdout: '' } });
    expect(verifyProvenance('1.2.0', none.run).ok).toBe(false);
    const r = applyUpdate({ kind: 'npm' }, { available: 1, detail: '', changes: [], version: '1.2.0' }, none.run);
    expect(r.ok).toBe(false);
    expect(none.calls.some((c) => c.startsWith('npm install -g'))).toBe(false);

    const badSig = fake({ 'npm view ccpocket@1.2.0 dist.attestations': { stdout: ATT }, 'npm audit signatures': { status: 1, stderr: '1 package has an invalid attestation' } });
    expect(verifyProvenance('1.2.0', badSig.run)).toMatchObject({ ok: false });
    expect(applyUpdate({ kind: 'npm' }, { available: 1, detail: '', changes: [], version: '1.2.0' }, badSig.run).ok).toBe(false);
    expect(badSig.calls.some((c) => c.startsWith('npm install -g'))).toBe(false);
    expect(verifyProvenance('1.2.0; rm -rf /', none.run).ok).toBe(false);
  });
  it('a verified version is downloaded without scripts, checked, then installed by its exact version (never "latest")', () => {
    const ok = fake({ 'npm view ccpocket@1.2.0 dist.attestations': { stdout: ATT }, 'npm audit signatures': { stdout: 'audited 40 packages\n40 packages have verified registry signatures\n1 package has a verified attestation' } });
    const r = applyUpdate({ kind: 'npm' }, { available: 1, detail: '', changes: [], version: '1.2.0' }, ok.run);
    expect(r.ok).toBe(true);
    const i = ok.calls.findIndex((c) => c.startsWith('npm install --prefix'));
    expect(ok.calls[i]).toContain('--ignore-scripts');
    expect(ok.calls.indexOf(ok.calls.find((c) => c.startsWith('npm audit signatures'))!)).toBeGreaterThan(i);
    expect(ok.calls.at(-1)).toBe('npm install -g ccpocket@1.2.0');
    expect(ok.calls.some((c) => c.includes('@latest'))).toBe(false);
  });
});

describe('restart after an unexpected stop', () => {
  it('raises an alert when the last run did not stop cleanly, and not after a clean stop', async () => {
    await agent.stop(); // one agent per home at a time
    const { runService } = await import('../src/service');
    const local = join(tmp, 'home', 'local.json');
    writeFileSync(local, JSON.stringify({ port: 1, token: 'x', pid: 999999 })); // left over by a crash
    const first = await runService({ toFile: false });
    await first.stop();
    expect(existsSync(local)).toBe(false); // a clean stop removes it
    const second = await runService({ toFile: false });
    await second.stop();
    const starts = verifyAudit().entries.filter((e) => e.event === 'agent.start').map((e) => e.detail.afterUnexpectedStop);
    expect(starts.slice(-2)).toEqual([true, false]);
    const restartAlerts = verifyAudit().entries.filter((e) => e.event === 'alert' && e.detail.kind === 'agent-restart');
    expect(restartAlerts).toHaveLength(1);
    agent.start(); // for afterAll
  });
});

describe('fail closed', () => {
  it('clock: measured against a relay on another machine; a relay on this PC shares its clock', async () => {
    const { clockSkew } = await import('../src/doctor');
    const at = (offsetMs: number) => (async () => new Response('{}', { headers: { date: new Date(Date.now() - offsetMs).toUTCString() } })) as unknown as typeof fetch;
    expect(Math.abs((await clockSkew('https://relay.example', at(0)))!)).toBeLessThan(2000);
    expect((await clockSkew('https://relay.example', at(10 * 60_000)))!).toBeGreaterThan(9 * 60_000);
    expect(await clockSkew('http://127.0.0.1:3000', at(10 * 60_000))).toBeNull();
    expect(await clockSkew('https://relay.example', (async () => { throw new Error('down'); }) as unknown as typeof fetch)).toBeNull();
  });
  it('an unreadable settings or key file stops ccpocket instead of falling back to defaults', async () => {
    const { loadConfig, loadDevice, UnreadableFile } = await import('../src/store');
    const cfgPath = join(tmp, 'home', 'config.json');
    const keep = existsSync(cfgPath) ? readFileSync(cfgPath, 'utf8') : null;
    writeFileSync(cfgPath, '{ "genericPush": tru');
    try { expect(() => loadConfig()).toThrow(UnreadableFile); } finally { if (keep === null) rmSync(cfgPath); else writeFileSync(cfgPath, keep); }
    const devPath = join(tmp, 'home', 'device.json');
    const dev = readFileSync(devPath, 'utf8');
    writeFileSync(devPath, JSON.stringify({ agentId: 1 }));
    try { expect(() => loadDevice()).toThrow(/cannot be read/); } finally { writeFileSync(devPath, dev); }
  });
});
