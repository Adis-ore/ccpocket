import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { projectIdFor } from '@ccpocket/shared';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-int-')));
process.env.CCPOCKET_HOME = join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude');
process.env.CCPOCKET_CLAUDE_SETTINGS = join(tmp, 'claude', 'settings.json');
const root = resolve(__dirname, '../../..');
const project = join(tmp, 'my-proj');
let agent: import('../src/agent').Agent;
let local: { port: number; close: () => Promise<void> };
let token = 'tok-' + Math.random();

beforeAll(async () => {
  execSync('npm run build -w packages/agent', { cwd: root, stdio: 'ignore' });
  mkdirSync(project, { recursive: true });
  const { Agent } = await import('../src/agent');
  const { startLocalServer } = await import('../src/local-server');
  const { saveLocal, loadConfig } = await import('../src/store');
  const { generateKeyPair } = await import('@ccpocket/shared');
  const k = generateKeyPair();
  const noop = () => undefined;
  agent = new Agent({ agentId: 'a1', token: 't', name: 'pc', publicKey: k.publicKey, secretKey: k.secretKey, relayUrl: 'http://127.0.0.1:1', phones: [] }, loadConfig(), { info: noop, warn: noop, error: noop, debug: noop });
  local = await startLocalServer(agent, token, () => undefined);
  saveLocal({ port: local.port, token, pid: process.pid });
});
afterAll(async () => { await local.close(); rmSync(tmp, { recursive: true, force: true }); });

describe('local API security', () => {
  it('needs the token and refuses browser origins', async () => {
    const url = `http://127.0.0.1:${local.port}/status`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await fetch(url, { headers: { authorization: `Bearer ${token}`, origin: 'https://evil.test' } })).status).toBe(401);
    expect((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });
});

describe('VS Code extension -> project detection', () => {
  it('opening and closing a folder adds and removes the project', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${local.port}/ext`, { headers: { 'x-ccpocket-token': token } });
    await new Promise<void>((r) => ws.once('open', () => r()));
    ws.send(JSON.stringify({ t: 'window', id: 'w1', folders: [project], focused: true }));
    for (let i = 0; i < 40 && !agent.projects().length; i++) await new Promise((r) => setTimeout(r, 50));
    const p = agent.projects().find((x) => x.path === project);
    expect(p?.open).toBe(true);
    expect(p?.status).toBe('idle');
    ws.send(JSON.stringify({ t: 'window.close', id: 'w1' }));
    for (let i = 0; i < 40 && agent.projects().length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(agent.projects()).toHaveLength(0);
    // a dropped connection also clears its windows
    const ws2 = new WebSocket(`ws://127.0.0.1:${local.port}/ext`, { headers: { 'x-ccpocket-token': token } });
    await new Promise<void>((r) => ws2.once('open', () => r()));
    ws2.send(JSON.stringify({ t: 'window', id: 'w2', folders: [project], focused: false }));
    for (let i = 0; i < 40 && !agent.projects().length; i++) await new Promise((r) => setTimeout(r, 50));
    ws2.terminate();
    for (let i = 0; i < 40 && agent.projects().length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(agent.projects()).toHaveLength(0);
  });
  it('rejects an extension connection without the token', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${local.port}/ext`, { headers: { 'x-ccpocket-token': 'nope' } });
    const err = await new Promise<string>((r) => { ws.on('unexpected-response', (_q, res) => r(String(res.statusCode))); ws.on('error', () => r('error')); });
    expect(['401', 'error']).toContain(err);
  });
});

describe('hooks drive the status model', () => {
  it('Notification -> needs-you, Stop -> finished, using the real hook command and the fake claude', async () => {
    const { planInstall, applyInstall, hookCommandFor } = await import('../src/hooks');
    applyInstall(planInstall((e) => hookCommandFor(e, process.execPath, join(root, 'packages/agent/dist/cli.js'))));
    agent.setWindow('t:1', [project], true);
    const id = projectIdFor(project);
    const child = spawn(process.execPath, [join(root, 'tools/fake-claude.js')], { cwd: project, env: { ...process.env, FAKE_CLAUDE_WORK_MS: '100' } });
    let out = ''; child.stdout.on('data', (d) => { out += d; });
    const status = () => agent.projects().find((p) => p.id === id)?.status;
    const until = async (want: string) => { for (let i = 0; i < 100 && status() !== want; i++) await new Promise((r) => setTimeout(r, 100)); return status(); };
    child.stdin.write('do it\r');
    expect(await until('needs-you')).toBe('needs-you');
    expect(out).toContain('Do you want to proceed?');
    child.stdin.write('1');
    expect(await until('finished')).toBe('finished');
    child.kill();
  }, 30_000);
});
