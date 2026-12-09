import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type Install = { kind: 'git'; root: string } | { kind: 'npm' };

/** A source checkout has a .git folder two levels above packages/agent/dist. */
export function detectInstall(cli = process.argv[1] ?? ''): Install {
  const root = resolve(dirname(cli), '../../..');
  return existsSync(resolve(root, '.git')) && existsSync(resolve(root, 'packages/agent')) ? { kind: 'git', root } : { kind: 'npm' };
}

const run = (cmd: string, args: string[], cwd?: string) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 600_000 });

export function currentVersion(): string {
  try { return (JSON.parse(readFileSync(resolve(dirname(process.argv[1] ?? ''), '../package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'; } catch { return '0.0.0'; }
}

/** Returns how many updates are waiting (git: commits behind origin; npm: 1 if a newer version exists). */
export function checkUpdate(inst: Install): { available: number; detail: string } {
  if (inst.kind === 'git') {
    const f = run('git', ['fetch', '--quiet'], inst.root);
    if (f.status !== 0) return { available: 0, detail: `could not reach GitHub: ${f.stderr.trim()}` };
    const n = run('git', ['rev-list', '--count', 'HEAD..@{u}'], inst.root);
    const behind = Number(n.stdout.trim() || 0);
    return { available: behind, detail: behind ? `${behind} new commit(s) on GitHub` : 'up to date' };
  }
  const v = run('npm', ['view', 'ccpocket', 'version']);
  const latest = v.stdout.trim();
  if (!latest) return { available: 0, detail: 'could not look up the latest version (is the package published?)' };
  return { available: latest !== currentVersion() ? 1 : 0, detail: latest !== currentVersion() ? `${currentVersion()} -> ${latest}` : `up to date (${latest})` };
}

/** Apply the update. Never discards local changes: a dirty or diverged checkout is reported, not overwritten. */
export function applyUpdate(inst: Install): { ok: boolean; log: string[] } {
  const log: string[] = [];
  const step = (label: string, r: ReturnType<typeof run>) => { log.push(r.status === 0 ? `✓ ${label}` : `✗ ${label}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ')}`); return r.status === 0; };
  if (inst.kind === 'npm') return { ok: step('npm install -g ccpocket@latest', run('npm', ['install', '-g', 'ccpocket@latest'])), log };
  const dirty = run('git', ['status', '--porcelain', '--untracked-files=no'], inst.root).stdout.trim();
  if (dirty) return { ok: false, log: ['✗ You have uncommitted changes in the source folder; commit or stash them, then run update again.'] };
  const ok = step('git pull --ff-only', run('git', ['pull', '--ff-only'], inst.root))
    && step('npm install', run('npm', ['install'], inst.root))
    && step('npm run build', run('npm', ['run', 'build'], inst.root));
  return { ok, log };
}
