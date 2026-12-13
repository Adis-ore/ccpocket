import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BRAND } from './brand.js';

/**
 * `ccpocket update`: only ever runs when the owner types it; ccpocket never updates itself. It shows what changed,
 * and for npm installs it verifies the package's npm provenance (signed build from the public repository) before
 * installing exactly the version it verified.
 */
export type Install = { kind: 'git'; root: string } | { kind: 'npm' };
export interface RunResult { status: number | null; stdout: string; stderr: string }
export type Run = (cmd: string, args: string[], cwd?: string) => RunResult;

const REPO = 'https://github.com/Adis-ore/ccpocket';
const PKG = BRAND.npmPackage;

/** A source checkout has a .git folder two levels above packages/agent/dist. */
export function detectInstall(cli = process.argv[1] ?? ''): Install {
  const root = resolve(dirname(cli), '../../..');
  return existsSync(resolve(root, '.git')) && existsSync(resolve(root, 'packages/agent')) ? { kind: 'git', root } : { kind: 'npm' };
}

const defaultRun: Run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 600_000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? r.error?.message ?? '' };
};

export function currentVersion(): string {
  try { return (JSON.parse(readFileSync(resolve(dirname(process.argv[1] ?? ''), '../package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'; } catch { return '0.0.0'; }
}

export interface UpdateCheck {
  available: number;
  detail: string;
  /** what changed: the new commits (source checkout) or where the release notes are (npm) */
  changes: string[];
  /** npm: the exact version that would be installed */
  version?: string;
}

/** How many updates are waiting (git: commits behind origin; npm: 1 if a newer version exists) and what changed. */
export function checkUpdate(inst: Install, run: Run = defaultRun, current = currentVersion()): UpdateCheck {
  if (inst.kind === 'git') {
    const f = run('git', ['fetch', '--quiet'], inst.root);
    if (f.status !== 0) return { available: 0, detail: `could not reach GitHub: ${f.stderr.trim()}`, changes: [] };
    const n = run('git', ['rev-list', '--count', 'HEAD..@{u}'], inst.root);
    const behind = Number(n.stdout.trim() || 0);
    const log = behind ? run('git', ['log', '--no-decorate', '--format=%h %s', '-n', '30', 'HEAD..@{u}'], inst.root).stdout.trim().split('\n').filter(Boolean) : [];
    if (behind > 30) log.push(`… and ${behind - 30} more`);
    return { available: behind, detail: behind ? `${behind} new commit(s) on GitHub` : 'up to date', changes: log };
  }
  const v = run('npm', ['view', PKG, 'version']);
  const latest = v.stdout.trim();
  if (v.status !== 0 || !/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(latest)) return { available: 0, detail: 'could not look up the latest version (is the package published?)', changes: [] };
  if (latest === current) return { available: 0, detail: `up to date (${latest})`, changes: [] };
  return { available: 1, detail: `${current} -> ${latest}`, changes: [`Release notes: ${REPO}/releases/tag/v${latest}`], version: latest };
}

/**
 * Check that this exact npm version was built from the public repository and signed (npm provenance), and that npm
 * can verify the registry signatures of it and everything it pulls in. Fails closed: no attestation, no install.
 */
export function verifyProvenance(version: string, run: Run = defaultRun): { ok: boolean; note: string } {
  if (!/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version)) return { ok: false, note: `"${version}" is not a version number` };
  const v = run('npm', ['view', `${PKG}@${version}`, 'dist.attestations', '--json']);
  type Attestations = { provenance?: { predicateType?: string } } | null;
  let att: Attestations = null;
  try { att = JSON.parse(v.stdout.trim() || 'null') as Attestations; } catch { att = null; }
  if (v.status !== 0 || !att?.provenance) return { ok: false, note: `${PKG}@${version} has no npm provenance attestation, so ccpocket will not install it` };
  const tmp = mkdtempSync(join(tmpdir(), 'ccp-update-'));
  try {
    // download only: no install scripts run here
    const i = run('npm', ['install', '--prefix', tmp, '--ignore-scripts', '--no-audit', '--no-fund', `${PKG}@${version}`]);
    if (i.status !== 0) return { ok: false, note: `could not download ${PKG}@${version}: ${tail(i)}` };
    const a = run('npm', ['audit', 'signatures', '--prefix', tmp]);
    if (a.status !== 0) return { ok: false, note: `npm could not verify the signatures and provenance: ${tail(a)}` };
    return { ok: true, note: tail(a) || 'signatures and provenance verified' };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
const tail = (r: RunResult) => (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ');

/** Apply the update. Never discards local changes: a dirty or diverged checkout is reported, not overwritten. */
export function applyUpdate(inst: Install, check: UpdateCheck, run: Run = defaultRun): { ok: boolean; log: string[] } {
  const log: string[] = [];
  const step = (label: string, r: RunResult) => { log.push(r.status === 0 ? `✓ ${label}` : `✗ ${label}: ${tail(r)}`); return r.status === 0; };
  if (inst.kind === 'npm') {
    if (!check.version) return { ok: false, log: ['✗ no version to install'] };
    const p = verifyProvenance(check.version, run);
    log.push(`${p.ok ? '✓' : '✗'} provenance of ${PKG}@${check.version}: ${p.note}`);
    if (!p.ok) return { ok: false, log };
    // exactly the version that was verified, never "latest" (it could change in between)
    return { ok: step(`npm install -g ${PKG}@${check.version}`, run('npm', ['install', '-g', `${PKG}@${check.version}`])), log };
  }
  const dirty = run('git', ['status', '--porcelain', '--untracked-files=no'], inst.root).stdout.trim();
  if (dirty) return { ok: false, log: ['✗ You have uncommitted changes in the source folder; commit or stash them, then run update again.'] };
  const ok = step('git pull --ff-only', run('git', ['pull', '--ff-only'], inst.root))
    && step('npm install', run('npm', ['install'], inst.root))
    && step('npm run build', run('npm', ['run', 'build'], inst.root));
  return { ok, log };
}
