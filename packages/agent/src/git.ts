import { execFile } from 'node:child_process';
import type { GitStatus } from '@ccpocket/shared';

export interface GitResult { ok: boolean; out: string; err: string }

/** Run git in a folder. Only fixed subcommands are exposed below; no force, reset --hard or clean. */
export function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (error, stdout, stderr) => {
      resolve({ ok: !error, out: stdout.toString(), err: (stderr.toString() || (error && !stdout ? error.message : '')).trimEnd() });
    });
  });
}

export async function isRepo(cwd: string): Promise<boolean> {
  return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).out.trim() === 'true';
}

export async function status(cwd: string): Promise<GitStatus> {
  const [st, stat, log, br] = await Promise.all([
    git(cwd, ['status', '--porcelain=v2', '--branch']),
    git(cwd, ['diff', 'HEAD', '--stat']),
    git(cwd, ['log', '-n', '10', '--pretty=format:%h%x09%s%x09%cr']),
    git(cwd, ['branch', '--format=%(refname:short)']),
  ]);
  if (!st.ok) throw new Error(st.err || 'not a git repository');
  let branch: string | null = null, ahead = 0, behind = 0;
  const files: GitStatus['files'] = [];
  for (const line of st.out.split('\n')) {
    if (line.startsWith('# branch.head ')) { const b = line.slice(14); branch = b === '(detached)' ? null : b; }
    else if (line.startsWith('# branch.ab ')) { const m = /\+(\d+) -(\d+)/.exec(line); if (m) { ahead = +m[1]!; behind = +m[2]!; } }
    else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const parts = line.split(' ');
      const xy = parts[1] ?? '..';
      const path = line.startsWith('2 ') ? line.split('\t')[0]!.split(' ').slice(9).join(' ') : parts.slice(8).join(' ');
      files.push({ path, index: xy[0] ?? '.', worktree: xy[1] ?? '.' });
    } else if (line.startsWith('? ')) files.push({ path: line.slice(2), index: '?', worktree: '?' });
    else if (line.startsWith('u ')) files.push({ path: line.split(' ').slice(10).join(' '), index: 'U', worktree: 'U' });
  }
  return {
    branch, ahead, behind, files,
    diffStat: stat.ok ? stat.out.trim() : '',
    log: log.out.split('\n').filter(Boolean).map((l) => { const [hash = '', subject = '', when = ''] = l.split('\t'); return { hash, subject, when }; }),
    branches: br.out.split('\n').map((s) => s.trim()).filter(Boolean),
  };
}

export async function commit(cwd: string, message: string, addAll: boolean): Promise<GitResult> {
  if (addAll) { const a = await git(cwd, ['add', '-A']); if (!a.ok) return a; }
  return git(cwd, ['commit', '-m', message]);
}
/** Plain push; on a branch with no upstream, publish it with -u (never forced). */
export async function push(cwd: string): Promise<GitResult> {
  const up = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 10_000);
  if (up.ok) return git(cwd, ['push'], 120_000);
  const [br, remotes] = await Promise.all([git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], 10_000), git(cwd, ['remote'], 10_000)]);
  const branch = br.out.trim(); const list = remotes.out.split('\n').map((r) => r.trim()).filter(Boolean);
  const remote = list.includes('origin') ? 'origin' : list[0];
  if (!br.ok || !branch || branch === 'HEAD' || !remote) return git(cwd, ['push'], 120_000); // let git explain
  return git(cwd, ['push', '-u', remote, branch], 120_000);
}
// fast-forward only: never creates a merge commit or opens an editor on the user's PC.
export const pull = (cwd: string) => git(cwd, ['pull', '--ff-only'], 120_000);
export async function checkout(cwd: string, branch: string): Promise<GitResult> {
  if (branch.startsWith('-')) return { ok: false, out: '', err: 'invalid branch name' };
  return git(cwd, ['checkout', branch]);
}

/** One cheap call for project cards: branch and number of changed files. */
export async function quick(cwd: string): Promise<{ branch: string | null; changed: number } | null> {
  const r = await git(cwd, ['status', '--porcelain=v2', '--branch'], 10_000);
  if (!r.ok) return null;
  let branch: string | null = null, changed = 0;
  for (const l of r.out.split('\n')) {
    if (l.startsWith('# branch.head ')) { const b = l.slice(14); branch = b === '(detached)' ? null : b; }
    else if (/^[12u?] /.test(l)) changed++;
  }
  return { branch, changed };
}
