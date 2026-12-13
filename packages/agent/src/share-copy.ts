import { spawnSync } from 'node:child_process';
import {
  chmodSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync,
  statfsSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/**
 * Building the guest's copy of a project ("snapshot"). Runs on the owner's PC before any guest has access, so running
 * git here is safe. After a guest has had the copy, ccpocket never runs git or other tools inside it on the host.
 *
 * The copy is your last commit (git projects) or the folder as it is (other projects), minus:
 *   - files git ignores (they are not in a commit; for other projects .gitignore is applied),
 *   - secret files (.env*, *.pem, *.key, id_rsa*, cloud credential files, …), listed so you can check them,
 *   - submodules, nested repositories and very large files.
 * It gets its own fresh git repository with one commit and no remotes, so no history or remote URLs come along.
 */

export interface Excluded { path: string; why: string }
export interface SnapshotPlan {
  project: string;
  name: string;
  git: { gitDir: string; head: string; branch: string | null; prefix: string; uncommitted: number } | null;
  include: string[];
  excluded: Excluded[];
  ignored: string[];
  bytes: number;
}

const SECRET_NAMES: [RegExp, string][] = [
  [/^\.env($|\.)/i, 'environment file (.env*)'],
  [/\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i, 'key or certificate file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)/i, 'SSH key'],
  [/^(\.netrc|_netrc|\.git-credentials|\.npmrc|\.pypirc|\.yarnrc\.yml|\.vault-token|\.htpasswd)$/i, 'credentials file'],
  [/^credentials(\.(json|ya?ml|csv|txt))?$/i, 'credentials file'],
  [/^(client_secret.*|.*service[-_]?account.*|firebase-adminsdk.*|gcp[-_]?key.*)\.json$/i, 'cloud credentials'],
  [/^terraform\.tfstate(\.backup)?$/i, 'Terraform state (holds secrets)'],
  [/\.tfvars(\.json)?$/i, 'Terraform variables'],
  [/^secrets?\.(json|ya?ml|toml|env|txt)$/i, 'secrets file'],
];
const SECRET_PATHS: [RegExp, string][] = [
  [/(^|\/)\.aws\/(credentials|config)$/i, 'AWS credentials'],
  [/(^|\/)\.kube\/config$/i, 'Kubernetes credentials'],
  [/(^|\/)\.docker\/config\.json$/i, 'Docker registry credentials'],
  [/(^|\/)\.(azure|gnupg|ssh|ccpocket|terraform)\//i, 'private folder'],
  [/(^|\/)\.config\/gcloud\//i, 'Google Cloud credentials'],
  [/(^|\/)\.claude\/\.credentials\.json$/i, 'Claude login'],
  [/(^|\/)\.claude\.json$/i, 'Claude account file'],
];
/** Why a path must never be shared, or null. Paths are relative and use "/". */
export function secretReason(rel: string): string | null {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  for (const [re, why] of SECRET_NAMES) if (re.test(name)) return why;
  for (const [re, why] of SECRET_PATHS) if (re.test(rel)) return why;
  return null;
}

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_SHARE_BYTES = 1024 * 1024 * 1024;
const KEEP_FREE_BYTES = 300 * 1024 * 1024;

/** git for the owner's own project (their config applies), never inside a guest copy. */
function gitOwn(args: string[], cwd: string, extra: { env?: NodeJS.ProcessEnv; input?: string } = {}): string {
  const r = spawnSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, input: extra.input, timeout: 300_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', LC_ALL: 'C', ...extra.env },
  });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.error?.message || '').trim().split('\n').slice(-2).join(' ')}`);
  return r.stdout;
}

/**
 * git with no user or system config, no hooks, no signing and a fixed identity: used for ccpocket's own repositories
 * (the snapshot), so nothing configured on the PC can run or change the result.
 */
export function neutralGitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'ccpocket', GIT_AUTHOR_EMAIL: 'ccpocket@localhost', GIT_COMMITTER_NAME: 'ccpocket', GIT_COMMITTER_EMAIL: 'ccpocket@localhost',
    ...extra,
  };
}
export const NEUTRAL_GIT_FLAGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
function gitNeutral(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string {
  const r = spawnSync('git', [...NEUTRAL_GIT_FLAGS, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300_000, env: neutralGitEnv(env) });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.error?.message || '').trim().split('\n').slice(-2).join(' ')}`);
  return r.stdout;
}

const splitZ = (s: string) => s.split('\0').filter(Boolean);

/** Decide what the guest gets. Reads only; shows the owner what is left out before anything is copied. */
export function planSnapshot(projectPath: string): SnapshotPlan {
  let project: string;
  try { project = realpathSync(projectPath); } catch { throw new Error(`folder not found: ${projectPath}`); }
  if (!lstatSync(project).isDirectory()) throw new Error(`not a folder: ${projectPath}`);
  const name = basename(project);
  const excluded: Excluded[] = [];
  const include: string[] = [];
  let bytes = 0;
  const isGit = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: project, encoding: 'utf8' }).stdout.trim() === 'true';

  if (isGit) {
    const gitDir = gitOwn(['rev-parse', '--absolute-git-dir'], project).trim();
    const prefix = gitOwn(['rev-parse', '--show-prefix'], project).trim();
    const headR = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { cwd: project, encoding: 'utf8' });
    if (headR.status !== 0) throw new Error('This repository has no commits yet. Commit your work first: the guest gets your last commit.');
    const head = headR.stdout.trim();
    const branch = spawnSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: project, encoding: 'utf8' }).stdout.trim() || null;
    const treeish = prefix ? `${head}:${prefix.replace(/\/$/, '')}` : `${head}^{tree}`;
    for (const line of splitZ(gitOwn(['ls-tree', '-r', '-z', '-l', treeish], project))) {
      const tab = line.indexOf('\t');
      const [mode = '', type = '', , size = '0'] = line.slice(0, tab).split(/\s+/);
      const path = line.slice(tab + 1);
      if (type === 'commit' || mode === '160000') { excluded.push({ path, why: 'submodule (not shared)' }); continue; }
      const secret = secretReason(path);
      if (secret) { excluded.push({ path, why: secret }); continue; }
      const n = Number(size) || 0;
      if (n > MAX_FILE_BYTES) { excluded.push({ path, why: 'larger than 50 MB' }); continue; }
      include.push(path); bytes += n;
    }
    const uncommitted = splitZ(gitOwn(['status', '--porcelain', '-z', '--', '.'], project)).length;
    return { project, name, git: { gitDir, head, branch, prefix, uncommitted }, include, excluded, ignored: [], bytes };
  }

  // Not a git project: use a throwaway empty repository just to apply .gitignore rules to the folder.
  const scratch = mkdtempSync(join(tmpdir(), 'ccp-scan-'));
  try {
    gitNeutral(['init', '-q', scratch], scratch);
    const env = { GIT_DIR: join(scratch, '.git'), GIT_WORK_TREE: project };
    const others = splitZ(gitOwn(['ls-files', '-z', '-o', '--exclude-standard'], project, { env }));
    const ignored = splitZ(gitOwn(['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'], project, { env }));
    for (const path of others) {
      if (path.endsWith('/')) { excluded.push({ path, why: 'nested git repository (not shared)' }); continue; }
      const secret = secretReason(path);
      if (secret) { excluded.push({ path, why: secret }); continue; }
      let st;
      try { st = lstatSync(join(project, path)); } catch { continue; }
      if (!st.isFile() && !st.isSymbolicLink()) { excluded.push({ path, why: 'special file' }); continue; }
      if (st.size > MAX_FILE_BYTES) { excluded.push({ path, why: 'larger than 50 MB' }); continue; }
      include.push(path); bytes += st.isFile() ? st.size : 0;
    }
    return { project, name, git: null, include, excluded, ignored, bytes };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

export interface Snapshot { work: string; baseGit: string; snapshotCommit: string }

/** Create <dir>/work (the guest's copy, its own one-commit repository) and <dir>/base.git (a pristine copy we keep). */
export function createSnapshot(plan: SnapshotPlan, dir: string, message: string): Snapshot {
  if (plan.bytes > MAX_SHARE_BYTES) throw new Error(`The project is too big to share (${fmtBytes(plan.bytes)}; the limit is ${fmtBytes(MAX_SHARE_BYTES)}).`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const free = statfsSync(dir);
    if (free.bavail * free.bsize < plan.bytes * 2 + KEEP_FREE_BYTES) throw new Error(`Not enough free disk space for a copy of ${fmtBytes(plan.bytes)}.`);
  } catch (e) { if ((e as Error).message.startsWith('Not enough')) throw e; }
  const work = join(dir, 'work');
  const baseGit = join(dir, 'base.git');
  mkdirSync(work, { mode: 0o755 });

  if (plan.git) {
    // Write the committed files of HEAD straight into the copy: a temporary index, so the owner's repository is untouched.
    const tmp = mkdtempSync(join(dir, 'tmp-'));
    try {
      const env = { GIT_INDEX_FILE: join(tmp, 'index') };
      const treeish = plan.git.prefix ? `${plan.git.head}:${plan.git.prefix.replace(/\/$/, '')}` : `${plan.git.head}^{tree}`;
      gitOwn([`--git-dir=${plan.git.gitDir}`, 'read-tree', treeish], dir, { env });
      if (plan.include.length) gitOwn([`--git-dir=${plan.git.gitDir}`, 'checkout-index', `--prefix=${work}/`, '-z', '--stdin'], dir, { env, input: plan.include.join('\0') + '\0' });
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  } else {
    for (const rel of plan.include) {
      const src = join(plan.project, rel);
      const dst = join(work, rel);
      mkdirSync(dirname(dst), { recursive: true, mode: 0o755 });
      const st = lstatSync(src);
      if (st.isSymbolicLink()) symlinkSync(readlinkSync(src), dst);
      else { copyFileSync(src, dst, constants.COPYFILE_EXCL); chmodSync(dst, st.mode & 0o777); } // a real copy: never a hard link
    }
  }

  // The copy's own repository: one commit, no remotes, no history. Then a pristine bare clone kept outside the copy.
  gitNeutral(['init', '-q', '-b', 'main', work], dir);
  gitNeutral(['add', '-A', '-f'], work);
  gitNeutral(['commit', '-q', '--no-verify', '--allow-empty', '-m', message], work);
  const snapshotCommit = gitNeutral(['rev-parse', 'HEAD'], work).trim();
  gitNeutral(['clone', '-q', '--bare', '--no-hardlinks', work, baseGit], dir);
  gitNeutral(['remote', 'remove', 'origin'], baseGit);
  writeFileSync(join(dir, '.created'), new Date().toISOString() + '\n', { mode: 0o600 });
  return { work, baseGit, snapshotCommit };
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
