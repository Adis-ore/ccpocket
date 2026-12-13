import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { NEUTRAL_GIT_FLAGS, neutralGitEnv } from './share-copy.js';

/**
 * Guest commands run only inside a Docker or Podman container:
 *   non-root (your user id, never 0), read-only root filesystem, only the copy mounted (at /work) plus a small /tmp,
 *   no host environment variables, all capabilities dropped, no-new-privileges, CPU / memory / process / file-size
 *   limits, and no network unless the owner turns it on.
 * If no container runtime works, guests get no terminal. There is no fallback that runs guest commands on the host.
 */
export type RuntimeKind = 'docker' | 'podman';
export interface Runtime { kind: RuntimeKind; bin: string }

export interface Limits { cpus: number; memoryMb: number; pids: number; fileMb: number; tmpMb: number; network: boolean; diskMb: number }
export const DEFAULT_LIMITS: Limits = { cpus: 1, memoryMb: 1024, pids: 256, fileMb: 100, tmpMb: 256, network: false, diskMb: 300 };

/** The default image is built locally once: Node.js 22 + git + bash on Alpine (about 200 MB). Any image with sh and git works. */
export const DEFAULT_IMAGE = 'ccpocket-sandbox:1';
export const DEFAULT_IMAGE_DOCKERFILE = 'FROM node:22-alpine\nRUN apk add --no-cache git bash\n';

/** Finds Docker or Podman whose engine actually answers. CCPOCKET_CONTAINER_BIN picks one (or "none" to pretend there is none). */
export function detectRuntime(env: NodeJS.ProcessEnv = process.env): Runtime | null {
  const forced = env.CCPOCKET_CONTAINER_BIN;
  if (forced === 'none') return null;
  const candidates: Runtime[] = forced ? [{ kind: /podman/.test(forced) ? 'podman' : 'docker', bin: forced }] : [{ kind: 'docker', bin: 'docker' }, { kind: 'podman', bin: 'podman' }];
  for (const c of candidates) {
    const r = spawnSync(c.bin, ['version', '--format', c.kind === 'docker' ? '{{.Server.Version}}' : '{{.Version}}'], { encoding: 'utf8', timeout: 15_000 });
    if (r.status === 0 && r.stdout.trim()) return c;
  }
  return null;
}

export interface Mount { src: string; dst: string; readOnly: boolean }
export interface RunSpec {
  name: string; shareId: string; image: string; mounts: Mount[]; workdir: string;
  entrypoint: string; cmd: string[]; tty: boolean; limits: Limits; uid: number; gid: number; env?: Record<string, string>;
}

const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/;

/** The exact `docker run` / `podman run` arguments. Pure, so every rule above is unit-tested. */
export function runArgs(rt: Runtime, s: RunSpec): string[] {
  if (s.uid === 0 || s.gid === 0) throw new Error('refusing to run guest commands as root: run ccpocket as a normal user');
  if (!SAFE_NAME.test(s.name) || !SAFE_NAME.test(s.shareId)) throw new Error('bad container name');
  if (s.mounts.some((m) => /[,=\n\r]/.test(m.src) || /[,=\n\r]/.test(m.dst))) throw new Error('a folder path contains "," or "=", which container mounts cannot take');
  const L = s.limits;
  const a = [
    'run', '--rm', '--name', s.name, '--label', `ccpocket.share=${s.shareId}`, '--hostname', 'sandbox',
    '--user', `${s.uid}:${s.gid}`, '--read-only', '--tmpfs', `/tmp:rw,nosuid,nodev,size=${L.tmpMb}m`,
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--network', L.network ? 'bridge' : 'none',
    '--cpus', String(L.cpus), '--memory', `${L.memoryMb}m`, '--memory-swap', `${L.memoryMb}m`, '--pids-limit', String(L.pids),
    '--ulimit', `fsize=${L.fileMb * 1024 * 1024}`, '--ulimit', 'nofile=1024:1024', '--ulimit', 'core=0',
    '--workdir', s.workdir, '--entrypoint', s.entrypoint,
    '--env', 'HOME=/tmp', '--env', 'TERM=xterm-256color', '--env', 'LANG=C.UTF-8',
  ];
  for (const [k, v] of Object.entries(s.env ?? {})) a.push('--env', `${k}=${v}`);
  for (const m of s.mounts) a.push('--mount', `type=bind,src=${m.src},dst=${m.dst}${m.readOnly ? ',readonly' : ''}`);
  // rootless Podman: keep the user's id inside so files written to /work stay theirs; Docker: a tiny init reaps processes
  a.push(...(rt.kind === 'podman' ? ['--userns=keep-id'] : ['--init']));
  a.push(s.tty ? '-it' : '-i', s.image, ...s.cmd);
  return a;
}

export const TERMINAL_CMD = ['-c', 'if command -v bash >/dev/null 2>&1; then exec bash -i; else exec sh -i; fi'];

export function imageExists(rt: Runtime, image: string): boolean {
  return spawnSync(rt.bin, ['image', 'inspect', image], { stdio: 'ignore', timeout: 20_000 }).status === 0;
}

/** Makes sure the sandbox image is there (building the default one if needed) and has git (needed for the patch). */
export function ensureImage(rt: Runtime, image: string, onLog: (line: string) => void = () => undefined): { ok: boolean; note: string } {
  if (!imageExists(rt, image)) {
    if (image !== DEFAULT_IMAGE) return { ok: false, note: `The sandbox image ${image} is not on this PC. Pull it first: ${rt.bin} pull ${image}` };
    onLog(`Building the sandbox image ${image} (once, about 200 MB)…`);
    const b = spawnSync(rt.bin, ['build', '-t', image, '-'], { input: DEFAULT_IMAGE_DOCKERFILE, encoding: 'utf8', timeout: 900_000 });
    if (b.status !== 0) return { ok: false, note: `Could not build the sandbox image: ${(b.stderr || '').trim().split('\n').slice(-3).join(' | ')}` };
  }
  const g = spawnSync(rt.bin, ['run', '--rm', '--network', 'none', '--entrypoint', 'sh', image, '-c', 'command -v git'], { encoding: 'utf8', timeout: 60_000 });
  if (g.status !== 0) return { ok: false, note: `The sandbox image ${image} has no git (needed to collect the guest's changes).` };
  return { ok: true, note: 'ready' };
}

/** Stops every container of a share (used when a share ends or the guest is revoked). */
export function killShareContainers(rt: Runtime, shareId: string): number {
  if (!SAFE_NAME.test(shareId)) return 0;
  const ps = spawnSync(rt.bin, ['ps', '-aq', '--filter', `label=ccpocket.share=${shareId}`], { encoding: 'utf8', timeout: 20_000 });
  const ids = ps.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  if (ids.length) spawnSync(rt.bin, ['rm', '-f', ...ids], { stdio: 'ignore', timeout: 30_000 });
  return ids.length;
}
export function killContainer(rt: Runtime, name: string): void {
  if (SAFE_NAME.test(name)) spawnSync(rt.bin, ['rm', '-f', name], { stdio: 'ignore', timeout: 30_000 });
}

/** Run a command in a fresh container and capture its output (bounded). */
export function runCapture(rt: Runtime, spec: RunSpec, timeoutMs: number, maxBytes: number): Promise<{ code: number | null; stdout: Buffer; stderr: string; truncated: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(rt.bin, runArgs(rt, { ...spec, tty: false }), { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = []; let n = 0; let truncated = false; let err = '';
    const timer = setTimeout(() => { killContainer(rt, spec.name); child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      n += d.length;
      if (n > maxBytes) { if (!truncated) { truncated = true; killContainer(rt, spec.name); child.kill('SIGKILL'); } return; }
      out.push(d);
    });
    child.stderr.on('data', (d: Buffer) => { if (err.length < 20_000) err += d.toString('utf8'); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(out), stderr: err, truncated }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, stdout: Buffer.alloc(0), stderr: e.message, truncated }); });
  });
}

/**
 * The guest's changes as one binary git patch against the snapshot commit.
 * Uses the pristine snapshot (base.git, which the guest never had) as git's database with a throwaway index and object
 * folder, and the copy only as files to compare — so nothing the guest put in the copy's .git (hooks, config, filters)
 * is ever used. Runs inside a container when there is a runtime; without one (file-only shares, where the guest could
 * never run anything) it runs the same three git steps on the host with no user config and no hooks.
 */
const PATCH_SCRIPT = [
  'set -eu',
  'mkdir -p /tmp/ccp-objects',
  'export GIT_DIR=/base.git GIT_WORK_TREE=/work GIT_INDEX_FILE=/tmp/ccp-index GIT_OBJECT_DIRECTORY=/tmp/ccp-objects GIT_ALTERNATE_OBJECT_DIRECTORIES=/base.git/objects GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null HOME=/tmp',
  'G="git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.bare=false -c core.autocrlf=false -c safe.directory=*"',
  '$G read-tree "$1"',
  '$G add -A',
  '$G diff --cached --binary --full-index --no-renames --no-ext-diff --no-textconv --no-color "$1"',
].join('\n');
export const MAX_PATCH_BYTES = 50 * 1024 * 1024;

export async function makePatch(o: { shareId: string; shareDir: string; snapshotCommit: string; runtime: Runtime | null; image: string; limits?: Limits }): Promise<Buffer> {
  if (!/^[0-9a-f]{40,64}$/.test(o.snapshotCommit)) throw new Error('bad snapshot commit');
  const work = join(o.shareDir, 'work'); const baseGit = join(o.shareDir, 'base.git');
  if (o.runtime) {
    const r = await runCapture(o.runtime, {
      name: `ccpocket-${o.shareId}-patch`, shareId: o.shareId, image: o.image,
      mounts: [{ src: baseGit, dst: '/base.git', readOnly: true }, { src: work, dst: '/work', readOnly: true }],
      workdir: '/tmp', entrypoint: '/bin/sh', cmd: ['-c', PATCH_SCRIPT, 'ccpocket-patch', o.snapshotCommit], tty: false,
      limits: { ...(o.limits ?? DEFAULT_LIMITS), network: false, tmpMb: 1024 }, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000,
    }, 300_000, MAX_PATCH_BYTES);
    if (r.truncated) throw new Error('the changes are larger than 50 MB');
    if (r.code !== 0) throw new Error(`could not collect the changes in the sandbox: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`);
    return r.stdout;
  }
  const tmp = mkdtempSync(join(o.shareDir, 'patch-'));
  try {
    mkdirSync(join(tmp, 'objects'));
    const env = neutralGitEnv({
      GIT_DIR: baseGit, GIT_WORK_TREE: work, GIT_INDEX_FILE: join(tmp, 'index'), GIT_OBJECT_DIRECTORY: join(tmp, 'objects'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(baseGit, 'objects'),
    });
    const flags = [...NEUTRAL_GIT_FLAGS, '-c', 'core.bare=false'];
    const run = (args: string[], max = 1024 * 1024) => {
      // cwd is the share folder, never the copy
      const r = spawnSync('git', [...flags, ...args], { cwd: o.shareDir, env, maxBuffer: max, timeout: 300_000 });
      if (r.status !== 0) throw new Error(`could not collect the changes: ${String(r.stderr ?? r.error?.message ?? '').trim().split('\n').slice(-2).join(' ')}`);
      return r.stdout as Buffer;
    };
    run(['read-tree', o.snapshotCommit]);
    run(['add', '-A']);
    return run(['diff', '--cached', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', o.snapshotCommit], MAX_PATCH_BYTES);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
