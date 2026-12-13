/**
 * M10 done criteria, end to end with the real pieces: the guest listener as its own process, a real container
 * (Docker or Podman with a small image), and a fake `tailscale` that records Funnel on/off.
 * A guest joins with the link and the code after the owner says yes, edits a file, runs commands in the container
 * terminal, is cut off in the middle of a command, and the owner reviews and applies the changes to a new branch
 * while the original branch, files and uncommitted work stay as they were.
 * Skipped when there is no container runtime or no image (set CCPOCKET_TEST_IMAGE, default alpine/git:latest).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import type { JoinRequest } from '@ccpocket/shared';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-flow-')));
process.env.CCPOCKET_HOME = join(tmp, 'home');
process.env.CCPOCKET_TAILSCALE_BIN = join(tmp, 'bin', 'tailscale');
const IMAGE = process.env.CCPOCKET_TEST_IMAGE ?? 'alpine/git:latest';
const CLI = resolve(__dirname, '../src/cli.ts');
const TSX = pathToFileURL(resolve(__dirname, '../../../node_modules/tsx/dist/loader.mjs')).href;

const { detectRuntime, imageExists, killShareContainers } = await import('../src/sandbox');
const { planSnapshot, createSnapshot } = await import('../src/share-copy');
const { loadShare, newShareId, patchPathOf, saveShare, shareDirOf } = await import('../src/share-store');
const { ShareManager, forkListener } = await import('../src/shares');
const { applyToBranch, parsePatch, riskReport } = await import('../src/share-patch');

const rt = detectRuntime();
const ready = !!rt && imageExists(rt, IMAGE) && existsSync(new URL(TSX));

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });

const project = join(tmp, 'project');
const ui = join(tmp, 'ui');
const funnelLog = join(tmp, 'bin', 'tailscale.log');
const funnelState = join(tmp, 'bin', 'funnel.state');

beforeAll(() => {
  // a fake tailscale: Funnel on/off is written to a file; `serve status --json` reports what is public
  mkdirSync(join(tmp, 'bin'));
  writeFileSync(process.env.CCPOCKET_TAILSCALE_BIN!, [
    '#!/bin/sh',
    `echo "$*" >> '${funnelLog}'`,
    'case "$1 $2" in',
    `  "serve status") if [ -s '${funnelState}' ]; then echo '{"AllowFunnel":{"pc.example.ts.net:8443":true}}'; else echo '{}'; fi ;;`,
    `  "funnel --bg") echo on > '${funnelState}' ;;`,
    `  "funnel --https=8443") : > '${funnelState}' ;;`,
    '  *) echo "fake tailscale: $*" >&2; exit 1 ;;',
    'esac',
  ].join('\n') + '\n');
  chmodSync(process.env.CCPOCKET_TAILSCALE_BIN!, 0o755);

  mkdirSync(join(ui, 'assets'), { recursive: true });
  writeFileSync(join(ui, 'guest.html'), '<!doctype html><title>guest</title>');

  mkdirSync(join(project, 'src'), { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  writeFileSync(join(project, 'src', 'app.ts'), 'export const hello = "world";\n');
  writeFileSync(join(project, 'README.md'), '# demo\n');
  writeFileSync(join(project, '.env'), 'API_KEY=never-shared\n');
  git(project, 'add', '-A'); git(project, 'commit', '-q', '-m', 'first');
  writeFileSync(join(project, 'README.md'), '# demo (my uncommitted edit)\n');
});
let shareId = '';
afterAll(() => {
  if (rt && shareId) killShareContainers(rt, shareId); // only if the test failed half way
  rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!ready)(`guest sharing end to end (${rt?.bin ?? 'no container runtime'}, ${IMAGE})`, () => {
  it('join → edit → command in the container → cut off mid-command → review → apply to a new branch', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const alerts: string[] = [];
    const audit: string[] = [];
    const noop = () => undefined;
    const mgr = new ShareManager({
      log: { info: noop, warn: noop, error: noop, debug: noop },
      publish: noop, alert: (_k, text) => { alerts.push(text); }, audit: (e) => { audit.push(e); },
      startListener: (p, origin) => forkListener(CLI, p, origin, ui, ['--import', TSX]),
      guestPort: port, guestOrigin: base,
    });

    // the owner prepares the share like `ccpocket share --mode edit+run` does
    const plan = planSnapshot(project);
    expect(plan.excluded.map((e) => e.path)).toContain('.env');
    const id = newShareId();
    shareId = id;
    const snap = createSnapshot(plan, shareDirOf(id), 'Snapshot for the flow test');
    const now = Date.now();
    saveShare({
      id, project: plan.project, projectName: plan.name, guest: 'Sam Lee', mode: 'edit+run', createdAt: now, expiresAt: now + 3_600_000, startedAt: null,
      state: 'ready', endedAt: null, endReason: null, git: !!plan.git, baseCommit: plan.git?.head ?? null, baseBranch: plan.git?.branch ?? null,
      gitPrefix: plan.git?.prefix ?? '', snapshotCommit: snap.snapshotCommit, excluded: plan.excluded, image: IMAGE, network: false,
      joined: false, patch: null, appliedBranch: null, error: null,
    });
    const started = await mgr.start(id);
    expect(started.invite.startsWith(`${base}/g/${id}#`)).toBe(true);
    expect(mgr.funnelOn()).toBe(true);
    expect(readFileSync(funnelLog, 'utf8')).toMatch(/funnel --bg --https=8443 http:\/\/127\.0\.0\.1:\d+/);

    // the guest: link token + one-time code, then the owner says yes
    let cookie = '';
    const req = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${base}/g/${id}${path}`, {
        method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { origin: base } : {}), ...(cookie ? { cookie } : {}) },
      });
      const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]!;
      const text = await res.text();
      let json: Record<string, unknown> = {}; try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not json */ }
      return { status: res.status, json };
    };
    const asked = new Promise<JoinRequest>((r) => mgr.once('join', r));
    const token = started.invite.split('#')[1]!;
    const j = await req('POST', '/api/join', { token, code: started.code });
    expect(j.status).toBe(202);
    const jr = await asked;
    expect(jr.guest).toBe('Sam Lee');
    expect(alerts.some((a) => a.includes('asks to join'))).toBe(true);
    expect(mgr.decide(jr.joinId, true, 'in the test')).toBe(true);
    await until(async () => (await req('GET', `/api/join/${String(j.json.joinId)}`)).json.status === 'approved', 'the approval');
    expect(cookie).toMatch(/^ccg=/);

    // edit a file in the copy
    const tree = await req('GET', '/api/tree');
    expect(JSON.stringify(tree.json)).toContain('app.ts');
    expect(JSON.stringify(tree.json)).not.toContain('.env');
    expect((await req('PUT', '/api/file', { path: 'src/app.ts', content: 'export const hello = "guest";\n' })).status).toBe(200);

    // the owner lowers the role live, then gives the terminal back
    expect(mgr.setMode(id, 'read-only', 'in the test').ok).toBe(true);
    await until(async () => (await req('PUT', '/api/file', { path: 'src/app.ts', content: 'nope\n' })).status === 403, 'read-only to apply');
    expect(mgr.setMode(id, 'edit+run', 'in the test').ok).toBe(true);

    // commands run in the container: not root, read-only system, no network, the copy at /work
    const ws = new WebSocket(`${base.replace('http', 'ws')}/g/${id}/ws`, { headers: { origin: base, cookie } });
    let out = '';
    const notices: string[] = [];
    let ended = '';
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as { t: string; data?: string; text?: string; reason?: string };
      if (m.t === 'term.data' && m.data) out += m.data;
      if (m.t === 'notice' && m.text) notices.push(m.text);
      if (m.t === 'ended') ended = m.reason ?? 'ended';
    });
    const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
    await new Promise((r, e) => { ws.once('open', r); ws.once('error', e); });
    ws.send(JSON.stringify({ t: 'term.open', cols: 120, rows: 30 }));
    const run = (line: string) => ws.send(JSON.stringify({ t: 'term.input', data: `${line}\r` }));
    run('echo made > /work/made-in-container.txt && echo "OK-$((20+22))"');
    await until(() => out.includes('OK-42'), `the first command (output so far: ${JSON.stringify(out.slice(-300))}, notices: ${notices.join(' | ')})`, 60_000);
    run('echo "UID-$(id -u)"; touch /etc/x 2>/dev/null && echo RW-ROOT || echo "RO-ROOT-$((3*3))"; [ "$(wc -l < /proc/net/route)" -le 1 ] && echo "NO-NET-$((2+3))"');
    await until(() => out.includes('NO-NET-5'), 'the sandbox checks');
    expect(out).toContain(`UID-${process.getuid?.() ?? 1000}`);
    expect(out).not.toMatch(/UID-0\b/);
    expect(out).toContain('RO-ROOT-9');
    expect(out).not.toContain('RW-ROOT\r');
    expect(existsSync(join(shareDirOf(id), 'work', 'made-in-container.txt'))).toBe(true);
    expect(existsSync(join(project, 'made-in-container.txt'))).toBe(false); // the real project is never touched

    // cut off in the middle of a long command
    run('echo "LONG-START-$((1+1))"; sleep 600');
    await until(() => out.includes('LONG-START-2'), 'the long command');
    const running = () => (spawnSync(rt!.bin, ['ps', '-q', '--filter', `label=ccpocket.share=${id}`], { encoding: 'utf8' }).stdout ?? '').trim();
    expect(running()).not.toBe('');
    const t0 = Date.now();
    await mgr.end(id, 'revoked by the owner');
    expect(await closed).toBe(4001);
    expect(ended).toBe('revoked by the owner');
    expect(running()).toBe('');
    expect(Date.now() - t0).toBeLessThan(60_000);
    // with its last share gone the listener process stops (connection refused); either way the guest is out
    expect(await req('GET', '/api/tree').then((x) => x.status, () => 'unreachable')).not.toBe(200);
    expect(mgr.funnelOn()).toBe(false);
    expect(readFileSync(funnelLog, 'utf8')).toContain('funnel --https=8443 off');
    expect(readFileSync(funnelState, 'utf8')).toBe('');

    // review: the patch was collected in the sandbox when the share ended
    const meta = loadShare(id)!;
    expect(meta.state).toBe('ended');
    expect(meta.error).toBeNull();
    const patch = readFileSync(patchPathOf(id), 'utf8');
    const parsed = parsePatch(patch);
    expect(parsed.blocked).toEqual([]);
    expect(parsed.files.map((f) => f.path).sort()).toEqual(['made-in-container.txt', 'src/app.ts']);
    expect(riskReport(parsed).filter((f) => f.level === 'high')).toEqual([]);

    // apply: a new branch from the commit the share started from; nothing else in the project changes
    const before = { head: git(project, 'rev-parse', 'main'), branch: git(project, 'branch', '--show-current'), status: git(project, 'status', '--porcelain'), readme: readFileSync(join(project, 'README.md'), 'utf8') };
    const r = applyToBranch({ project, baseCommit: meta.baseCommit!, gitPrefix: meta.gitPrefix, patchPath: patchPathOf(id), guest: meta.guest, shareId: id, shareDir: shareDirOf(id), when: new Date() });
    expect(r.branch).toMatch(/^share\/sam-lee-\d{4}-\d{2}-\d{2}$/);
    expect(git(project, 'rev-parse', 'main')).toBe(before.head);
    expect(git(project, 'branch', '--show-current')).toBe(before.branch);
    expect(git(project, 'status', '--porcelain')).toBe(before.status);
    expect(readFileSync(join(project, 'README.md'), 'utf8')).toBe(before.readme);
    expect(git(project, 'show', `${r.branch}:src/app.ts`)).toContain('"guest"');
    expect(git(project, 'show', `${r.branch}:made-in-container.txt`)).toBe('made');
    expect(git(project, 'rev-parse', `${r.branch}~1`)).toBe(before.head);
    expect(audit).toEqual(expect.arrayContaining(['share.start', 'share.join.allow', 'share.role', 'guest.save', 'guest.command', 'share.end', 'funnel.on', 'funnel.off']));
  }, 180_000);
});
