import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentMsg, SecureChannel, generateKeyPair, projectIdFor, type PhoneMsg } from '@ccpocket/shared';
import { Http, WsClient, isEnv, isT, startTestServer } from '../../server/test/harness';
import { SoftAuthenticator } from '../../server/test/softauth';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-agent-')));
process.env.CCPOCKET_HOME = join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude');
process.env.CCPOCKET_CLAUDE_SETTINGS = join(tmp, 'claude', 'settings.json');
process.env.CCPOCKET_CLAUDE_BIN = resolve(__dirname, '../../../tools/fake-claude.js');
process.env.FAKE_CLAUDE_WORK_MS = '200';

let srv: Awaited<ReturnType<typeof startTestServer>>;
let agent: import('../src/agent').Agent;
const project = join(tmp, 'proj-a');

beforeAll(async () => {
  mkdirSync(project, { recursive: true });
  execSync('git init -q && git config user.email t@t && git config user.name t', { cwd: project });
  srv = await startTestServer();
  const { ensureDevice } = await import('../src/setup');
  const { loadConfig } = await import('../src/store');
  const { Agent } = await import('../src/agent');
  const device = await ensureDevice(srv.origin, 'test-pc');
  const cfg = loadConfig(); cfg.savedProjects = [project];
  const noop = () => undefined;
  agent = new Agent(device, cfg, { info: noop, warn: noop, error: noop, debug: noop }, { stopSettleMs: 100 });
  agent.start();
});
afterAll(async () => { await agent.stop(); await srv.close(); rmSync(tmp, { recursive: true, force: true }); });

describe('agent with fake claude', () => {
  it('pairs, then streams a terminal to a phone and reports finish', async () => {
    const { relayHttp } = await import('../src/relay-client');
    for (let i = 0; i < 50 && !agent.relay.connected; i++) await new Promise((r) => setTimeout(r, 50));
    expect(agent.relay.connected).toBe(true);

    // pair a phone
    const start = await relayHttp<{ code: string }>(srv.origin, 'POST', '/api/pair/start', { token: agent.device.token });
    const http = new Http(srv.origin);
    const auth = new SoftAuthenticator(srv.origin, 'localhost');
    const keys = generateKeyPair();
    const o = await http.req('POST', '/api/pair/options', { code: start.code });
    const asked = new Promise<{ pairingId: string; code: string }>((res) => agent.once('pair.request', res));
    const done = await http.req('POST', '/api/pair/complete', { code: start.code, challengeId: o.json.challengeId, phoneName: 'Pixel 7', phonePublicKey: keys.publicKey, registration: auth.create(o.json.options) });
    expect(done.status).toBe(200);
    const pr = await asked;
    expect(pr.code).toMatch(/^\d{4}$/);
    agent.decidePair(pr.pairingId, true);
    for (let i = 0; i < 40; i++) { const s = await http.req('POST', '/api/pair/status', { pairingId: done.json.pairingId, claim: done.json.claim }); if (s.json.status === 'approved') break; await new Promise((r) => setTimeout(r, 50)); }

    // connect the phone
    const ws = new WsClient(srv.origin.replace('http', 'ws') + '/ws/phone', { cookie: http.cookie, origin: srv.origin });
    await ws.opened();
    const ch = new SecureChannel(keys.secretKey, agent.device.publicKey, { send: Date.now() });
    const inbox: AgentMsg[] = [];
    const pump = async () => { for (;;) { const f = await ws.waitFor(isEnv, 60_000).catch(() => null); if (!f) return; const m = AgentMsg.safeParse(ch.open(f.env.kind, f.env)); if (m.success) inbox.push(m.data); } };
    void pump();
    const send = (m: PhoneMsg, risky = false) => { const kind = risky ? 'risky' : 'msg'; ws.send({ t: 'env', env: { to: agent.device.agentId, from: done.json.phoneId, kind, ...ch.seal(kind, m) } }); };
    const waitMsg = async <T extends AgentMsg['t']>(t: T, pred: (m: Extract<AgentMsg, { t: T }>) => boolean = () => true) => {
      for (let i = 0; i < 100; i++) { const m = inbox.find((x) => x.t === t && pred(x as never)); if (m) return m as Extract<AgentMsg, { t: T }>; await new Promise((r) => setTimeout(r, 50)); }
      throw new Error(`no ${t}; got ${inbox.map((x) => x.t).join(',')}`);
    };

    const hello = await waitMsg('hello'); expect(hello.agentName).toBe('test-pc');
    const list = await waitMsg('projects');
    const pid = projectIdFor(project);
    expect(list.projects.map((p) => p.id)).toContain(pid);
    expect(list.projects.find((p) => p.id === pid)?.status).toBe('offline');

    send({ t: 'term.open', projectId: pid, cols: 80, rows: 24 });
    await waitMsg('term.replay');
    const text = () => inbox.filter((m): m is Extract<AgentMsg, { t: 'term.data' | 'term.replay' }> => m.t === 'term.data' || m.t === 'term.replay').map((m) => m.data).join('');
    for (let i = 0; i < 60 && !text().includes('Fake Claude'); i++) await new Promise((r) => setTimeout(r, 50));
    expect(text()).toContain('Fake Claude');

    send({ t: 'term.input', projectId: pid, data: 'hello world\r' });
    for (let i = 0; i < 100 && !text().includes('Do you want to proceed?'); i++) await new Promise((r) => setTimeout(r, 50));
    expect(text()).toContain('hello world');
    expect(text()).toContain('Do you want to proceed?');

    // a digit answer must arrive as "risky"; sent as plain it is refused (nothing happens)
    send({ t: 'term.input', projectId: pid, data: '1' });
    await new Promise((r) => setTimeout(r, 400));
    expect(text()).not.toContain('Approved.');
    send({ t: 'term.input', projectId: pid, data: '1' }, true);
    for (let i = 0; i < 60 && !text().includes('Approved.'); i++) await new Promise((r) => setTimeout(r, 50));
    expect(text()).toContain('Approved.');

    // hooks: simulate the Stop hook coming through the agent
    agent.onHook('Stop', { cwd: project });
    const ev = await waitMsg('event', (m) => m.event.kind === 'finished');
    expect(ev.event.text).toContain('proj-a');
    const upd = inbox.filter((m) => m.t === 'project.update' && m.project.id === pid).pop();
    expect(upd && upd.t === 'project.update' && upd.project.status).toBe('finished');

    // git through the relay
    writeFileSync(join(project, 'a.txt'), 'x');
    send({ t: 'git.status', reqId: 'g1', projectId: pid });
    const g = await waitMsg('result', (m) => m.reqId === 'g1');
    expect(g.ok).toBe(true);
    expect(g.git?.files.some((f) => f.path === 'a.txt')).toBe(true);
    send({ t: 'git.commit', reqId: 'g2', projectId: pid, message: 'add a', addAll: true });
    expect((await waitMsg('result', (m) => m.reqId === 'g2')).ok).toBe(true);

    // phone cannot add arbitrary paths
    send({ t: 'project.add', reqId: 'p1', path: '/etc' });
    expect((await waitMsg('result', (m) => m.reqId === 'p1')).ok).toBe(false);
    ws.close();
  }, 40_000);

  it('usage limits, and a Stop that a keep-going hook turned around, reach the phone correctly', async () => {
    const { encodeProjectDir } = await import('../src/paths');
    const pid = projectIdFor(project);
    const card = () => agent.projects().find((p) => p.id === pid);
    const pushes: string[] = [];
    const spy = vi.spyOn(agent.relay, 'send').mockImplementation((f) => { if (f.t === 'notify') pushes.push(f.body); return true; });
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      agent.onHook('StopFailure', { cwd: project, error: 'rate_limit', last_assistant_message: "You've hit your session limit · resets 3:45pm" });
      expect(card()?.waiting?.resetsAt).toEqual(expect.any(Number));
      expect(pushes.at(-1)).toMatch(/^Claude hit its usage limit in proj-a · resets (\w{3} )?3:45pm\. It continues after the reset\.$/);
      // While it waits for the reset, Claude Code's idle reminder doesn't mean "needs you".
      agent.onHook('Notification', { cwd: project, notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
      expect(card()?.status).not.toBe('needs-you');
      agent.onHook('Notification', { cwd: project, notification_type: 'quota_auto_resume_fired', message: '' });
      expect(card()?.waiting ?? null).toBeNull();
      expect(pushes.at(-1)).toBe('Claude continued in proj-a after the usage limit reset.');

      // A Stop that another Stop hook sent back to work is not "finished".
      const dir = join(tmp, 'claude', 'projects', encodeProjectDir(project));
      mkdirSync(dir, { recursive: true });
      const transcript = join(dir, 'kept-going.jsonl');
      const stopLine = JSON.stringify({ type: 'system', subtype: 'stop_hook_summary' });
      writeFileSync(transcript, [JSON.stringify({ type: 'assistant' }), stopLine, JSON.stringify({ type: 'user', isMeta: true })].join('\n') + '\n');
      const before = pushes.length;
      agent.onHook('Stop', { cwd: project, transcript_path: transcript });
      await sleep(400);
      expect(pushes.slice(before)).toEqual([]);
      writeFileSync(transcript, [JSON.stringify({ type: 'assistant' }), stopLine].join('\n') + '\n');
      agent.onHook('Stop', { cwd: project, transcript_path: transcript });
      await sleep(400);
      expect(pushes.slice(before)).toEqual(['Claude finished in proj-a']);
      // A transcript outside Claude's own folder is never read: "finished" at once.
      writeFileSync(join(tmp, 'elsewhere.jsonl'), [stopLine, JSON.stringify({ type: 'user' })].join('\n') + '\n');
      agent.onHook('Stop', { cwd: project, transcript_path: join(tmp, 'elsewhere.jsonl') });
      expect(pushes.slice(before)).toEqual(['Claude finished in proj-a', 'Claude finished in proj-a']);
    } finally { spy.mockRestore(); }
  });
});
