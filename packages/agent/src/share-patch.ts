import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PathError, cleanRel } from './safe-path.js';

/**
 * Reading a guest's patch. Everything in it is hostile until the owner has looked at it: we parse it ourselves, refuse
 * anything that could reach outside the project, and list what deserves a careful look. It is never applied on its own.
 */

export interface AddedLine { line: number; text: string }
export interface PatchFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  oldMode: string | null;
  newMode: string | null;
  binary: boolean;
  added: AddedLine[];
  addedCount: number;
  removedCount: number;
}
export interface ParsedPatch { files: PatchFile[]; blocked: string[] }

/** C-style quoted git path ("a/sp\303\251cial") → string. */
function unquote(q: string): string {
  const bytes: number[] = [];
  const esc: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };
  for (let i = 1; i < q.length - 1; i++) {
    const c = q[i]!;
    if (c !== '\\') { for (const b of Buffer.from(c, 'utf8')) bytes.push(b); continue; }
    const n = q[i + 1] ?? '';
    if (/[0-7]/.test(n)) { bytes.push(parseInt(q.slice(i + 1, i + 4), 8)); i += 3; }
    else { bytes.push(esc[n] ?? n.charCodeAt(0)); i += 1; }
  }
  return Buffer.from(bytes).toString('utf8');
}
function readQuoted(s: string, from: number): { value: string; end: number } | null {
  if (s[from] !== '"') return null;
  for (let i = from + 1; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '"') return { value: unquote(s.slice(from, i + 1)), end: i + 1 };
  }
  return null;
}
/** "diff --git a/X b/Y" → [X, Y]. Unquoted names with spaces are split using the fact that X === Y without renames. */
function headerPaths(rest: string): [string, string] | null {
  if (rest.startsWith('"')) {
    const a = readQuoted(rest, 0); if (!a) return null;
    const tail = rest.slice(a.end + 1);
    const b = tail.startsWith('"') ? readQuoted(tail, 0)?.value : tail;
    if (b === undefined) return null;
    return [a.value.replace(/^a\//, ''), b.replace(/^b\//, '')];
  }
  if (rest.endsWith('"')) { const i = rest.indexOf(' "'); const b = readQuoted(rest, i + 1); return b ? [rest.slice(2, i), b.value.replace(/^b\//, '')] : null; }
  const L = (rest.length - 5) / 2;
  if (Number.isInteger(L) && L > 0) { const x = rest.slice(2, 2 + L); if (rest === `a/${x} b/${x}`) return [x, x]; }
  // different names (a rename or copy): only readable when " b/" appears once
  const i = rest.indexOf(' b/');
  if (rest.startsWith('a/') && i > 2 && rest.indexOf(' b/', i + 1) < 0) return [rest.slice(2, i), rest.slice(i + 3)];
  return null;
}

const MAX_KEEP_LINES = 20_000;

export function parsePatch(text: string): ParsedPatch {
  const files: PatchFile[] = [];
  const blocked: string[] = [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let cur: PatchFile | null = null;
  let inBinary = false;
  let hunk: { oldLeft: number; newLeft: number; newLine: number } | null = null;
  let kept = 0;
  const block = (why: string) => { if (blocked.length < 50) blocked.push(why); };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith('diff --git ')) {
      if (hunk && (hunk.oldLeft > 0 || hunk.newLeft > 0)) block(`${cur?.path}: a change block is cut short`);
      hunk = null; inBinary = false;
      const p = headerPaths(l.slice(11));
      if (!p) { block(`unreadable file header: ${l.slice(0, 200)}`); cur = null; continue; }
      if (p[0] !== p[1]) block(`${p[1]}: renamed or copied files are not accepted`);
      cur = { path: p[1], status: 'modified', oldMode: null, newMode: null, binary: false, added: [], addedCount: 0, removedCount: 0 };
      files.push(cur);
      continue;
    }
    if (!cur) { block(`text outside a file section: ${l.slice(0, 120)}`); continue; }
    if (hunk && (hunk.oldLeft > 0 || hunk.newLeft > 0)) {
      const c = l[0];
      if (c === '+') { hunk.newLeft--; cur.addedCount++; if (kept < MAX_KEEP_LINES) { cur.added.push({ line: hunk.newLine, text: l.slice(1) }); kept++; } hunk.newLine++; continue; }
      if (c === '-') { hunk.oldLeft--; cur.removedCount++; continue; }
      if (c === ' ' || l === '') { hunk.oldLeft--; hunk.newLeft--; hunk.newLine++; continue; }
      if (c === '\\') continue; // "\ No newline at end of file"
      block(`${cur.path}: unexpected line inside a change block`);
      hunk = null; continue;
    }
    if (l.startsWith('\\')) continue;
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) { hunk = { oldLeft: Number(h[2] ?? 1), newLeft: Number(h[4] ?? 1), newLine: Number(h[3]) }; continue; }
    if (inBinary) continue; // base85 data
    let m: RegExpExecArray | null;
    if ((m = /^new file mode (\d+)$/.exec(l))) { cur.status = 'added'; cur.newMode = m[1]!; continue; }
    if ((m = /^deleted file mode (\d+)$/.exec(l))) { cur.status = 'deleted'; cur.oldMode = m[1]!; continue; }
    if ((m = /^old mode (\d+)$/.exec(l))) { cur.oldMode = m[1]!; continue; }
    if ((m = /^new mode (\d+)$/.exec(l))) { cur.newMode = m[1]!; continue; }
    if ((m = /^index [0-9a-f]+\.\.[0-9a-f]+(?: (\d+))?$/.exec(l))) { if (m[1]) { cur.oldMode ??= m[1]; cur.newMode ??= m[1]; } continue; }
    if (l.startsWith('--- ') || l.startsWith('+++ ')) continue;
    if (l === 'GIT binary patch') { cur.binary = true; inBinary = true; continue; }
    if (/^Binary files .* differ$/.test(l)) { cur.binary = true; continue; }
    if (/^(rename|copy) (from|to) |^similarity index |^dissimilarity index /.test(l)) { block(`${cur.path}: renamed or copied files are not accepted`); continue; }
    block(`${cur.path}: unexpected line: ${l.slice(0, 120)}`);
  }
  if (hunk && (hunk.oldLeft > 0 || hunk.newLeft > 0)) block(`${cur?.path}: a change block is cut short`);

  for (const f of files) {
    try { cleanRel(f.path); } catch (e) { block(`${JSON.stringify(f.path)}: ${(e as PathError).message}`); continue; }
    if (f.path.split('/').some((x) => x.toLowerCase().replace(/[. ]+$/, '') === '.git')) block(`${f.path}: changes inside .git are not accepted`);
    for (const mode of [f.oldMode, f.newMode]) {
      if (mode === '120000') block(`${f.path}: symbolic links from guests are not accepted`);
      if (mode === '160000') block(`${f.path}: submodules from guests are not accepted`);
      if (mode && !['100644', '100755', '120000', '160000'].includes(mode)) block(`${f.path}: unusual file mode ${mode}`);
    }
  }
  return { files, blocked };
}

// ---------------------------------------------------------------- risk report

export type RiskLevel = 'high' | 'medium' | 'info';
export interface Finding { level: RiskLevel; file: string; line?: number; rule: string; why: string; count: number }

const FILE_RULES: { re: RegExp; level: RiskLevel; rule: string; why: string }[] = [
  { re: /(^|\/)package\.json$/, level: 'medium', rule: 'manifest', why: 'package.json changed: its scripts and dependencies run code on npm install / npm run' },
  { re: /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum|uv\.lock)$/, level: 'medium', rule: 'lockfile', why: 'lockfile changed: it decides exactly which package code is downloaded' },
  { re: /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|Pipfile|Gemfile|go\.mod|Cargo\.toml|composer\.json|pom\.xml|build\.gradle(\.kts)?|deno\.jsonc?|bunfig\.toml)$/, level: 'medium', rule: 'dependencies', why: 'dependency list changed' },
  { re: /(^|\/)(setup\.py|setup\.cfg|install\.sh|binding\.gyp|build\.rs|Makefile|GNUmakefile|CMakeLists\.txt|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|\.envrc)$/, level: 'high', rule: 'install-script', why: 'runs commands when someone installs or builds the project' },
  { re: /(^|\/)(\.github\/workflows\/|\.gitlab-ci\.yml$|\.circleci\/|azure-pipelines\.yml$|Jenkinsfile$|\.travis\.yml$|bitbucket-pipelines\.yml$|\.buildkite\/|\.drone\.yml$)/, level: 'high', rule: 'ci', why: 'CI workflow: runs on your CI, often with its secrets' },
  { re: /(^|\/)\.git(attributes|modules)$/, level: 'high', rule: 'git-files', why: '.git* file: can change how git filters and fetches files' },
  { re: /(^|\/)(\.git[^/]*$|\.github\/)/, level: 'medium', rule: 'git-files', why: '.git* / .github file' },
  { re: /(^|\/)(\.husky\/|\.pre-commit-config\.yaml$|lefthook\.ya?ml$|\.lintstagedrc|lint-staged\.config|\.simple-git-hooks)/, level: 'high', rule: 'git-hooks', why: 'git hook setup: runs on your PC when you commit' },
  { re: /(^|\/)(Dockerfile[^/]*|[^/]*\.dockerfile|docker-compose[^/]*\.ya?ml|compose[^/]*\.ya?ml|\.devcontainer\/)/i, level: 'medium', rule: 'container', why: 'container build or dev-container config' },
  { re: /(^|\/)(\.vscode\/(tasks|settings|launch|extensions)\.json$|\.idea\/)/, level: 'high', rule: 'editor', why: 'editor config: VS Code can run tasks and tools from it when you open the folder' },
  { re: /(^|\/)(\.claude\/|CLAUDE(\.local)?\.md$|\.mcp\.json$|AGENTS\.md$|\.cursorrules$|\.cursor\/)/, level: 'high', rule: 'ai-config', why: 'instructions or hooks for Claude Code: they steer what Claude does on your PC' },
  { re: /(^|\/)(\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zprofile)$/, level: 'high', rule: 'shell', why: 'shell start-up file' },
];
const LINE_RULES: { re: RegExp; level: RiskLevel; rule: string; why: string; only?: RegExp }[] = [
  { re: /"(pre|post)?install"\s*:|"prepare"\s*:|"(pre|post)?pack"\s*:|"prepublish(Only)?"\s*:/, only: /(^|\/)package\.json$/, level: 'high', rule: 'install-script', why: 'npm lifecycle script (runs automatically on npm install)' },
  { re: /"resolved"\s*:\s*"(?!https:\/\/registry\.npmjs\.org\/)|^\s*resolved\s+"(?!https:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/)|git\+ssh:|github:/, only: /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/, level: 'high', rule: 'lockfile-source', why: 'a package now comes from somewhere other than the npm registry' },
  { re: /^\s*"(@?[a-z0-9][\w.-]*(\/[\w.-]+)?)"\s*:\s*"([~^<>=]*\d|npm:|git\+|git:|github:|https?:|file:|link:|workspace:|latest|\*)/, only: /(^|\/)package\.json$/, level: 'medium', rule: 'new-dependency', why: 'adds or changes a dependency' },
  { re: /\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*['"`]|\bvm\.(runIn\w+|compileFunction)\b|\bexec\s*\(\s*compile\(|\bexecfile\b|__import__\s*\(/, level: 'high', rule: 'eval', why: 'runs code built from text (eval / Function)' },
  { re: /child_process|\bexecSync\b|\bexecFile(Sync)?\b|\bspawn(Sync)?\s*\(|\bsubprocess\b|\bos\.system\s*\(|\bos\.popen\b|Runtime\.getRuntime\(\)\.exec|\bShell(Execute)?\s*\(|\bDeno\.(run|Command)\b|Bun\.spawn/, level: 'medium', rule: 'process', why: 'starts other programs' },
  { re: /\bfetch\s*\(|XMLHttpRequest|\bhttps?\.(request|get)\s*\(|\bnet\.(connect|createConnection)\b|new\s+WebSocket\s*\(|\baxios\b|\brequests\.(get|post|put|patch|delete)\b|\burllib\b|\bcurl\s|\bwget\s|Invoke-WebRequest|\bsocket\.socket\b|\bdns\.(lookup|resolve)/, level: 'medium', rule: 'network', why: 'makes network calls' },
  { re: /[\u202A-\u202E\u2066-\u2069]/, level: 'high', rule: 'bidi', why: 'invisible text-direction characters (can hide what code really does)' },
  { re: /[\u200B-\u200D\u2060\uFEFF]/, level: 'medium', rule: 'invisible', why: 'invisible characters' },
  { re: /(?:\\x[0-9a-fA-F]{2}){8,}|(?:\\u[0-9a-fA-F]{4}){8,}|(?:%[0-9a-fA-F]{2}){12,}|String\.fromCharCode\((\s*\d+\s*,){8,}/, level: 'medium', rule: 'obfuscated', why: 'long run of escaped characters (possibly hidden code)' },
  { re: /[A-Za-z0-9+/_-]{200,}={0,2}/, level: 'medium', rule: 'blob', why: 'long encoded blob (base64 or similar)' },
  { re: /(\.\.[\\/]){2,}|~\/\.(ssh|aws|claude|ccpocket|config)|\/etc\/(passwd|shadow)|\$HOME\/\.|%APPDATA%|%USERPROFILE%|\/proc\/self/, level: 'medium', rule: 'path-escape', why: 'refers to files outside the project' },
];

export function riskReport(p: ParsedPatch): Finding[] {
  const out = new Map<string, Finding>();
  const add = (f: Omit<Finding, 'count'>) => {
    const k = `${f.file}\0${f.rule}`;
    const prev = out.get(k);
    if (prev) { prev.count++; return; }
    out.set(k, { ...f, count: 1 });
  };
  for (const f of p.files) {
    for (const r of FILE_RULES) if (r.re.test(f.path)) { add({ level: r.level, file: f.path, rule: r.rule, why: r.why }); break; }
    if (f.binary) add({ level: f.status === 'added' ? 'high' : 'medium', file: f.path, rule: 'binary', why: f.status === 'added' ? 'new binary file (cannot be reviewed as text)' : 'binary file changed' });
    if (f.newMode === '100755' && (f.status === 'added' || f.oldMode !== '100755')) add({ level: 'medium', file: f.path, rule: 'executable', why: 'made executable' });
    for (const a of f.added) {
      if (a.text.length > 500) add({ level: 'medium', file: f.path, line: a.line, rule: 'long-line', why: `very long line (${a.text.length} characters)` });
      for (const r of LINE_RULES) {
        if (r.only && !r.only.test(f.path)) continue;
        if (r.re.test(a.text)) add({ level: r.level, file: f.path, line: a.line, rule: r.rule, why: r.why });
      }
    }
  }
  const rank: Record<RiskLevel, number> = { high: 0, medium: 1, info: 2 };
  return [...out.values()].sort((a, b) => rank[a.level] - rank[b.level] || a.file.localeCompare(b.file));
}

/** Make text from a guest safe to print in a terminal: control characters (escape codes, carriage returns) and invisible direction marks become visible. */
export function sanitizeForTerminal(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
    .replace(/[\u202A-\u202E\u2066-\u2069\u200B-\u200D\u2060\uFEFF]/g, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);
}

// ---------------------------------------------------------------- apply

export interface ApplyInput {
  project: string; baseCommit: string; gitPrefix: string; patchPath: string; guest: string; shareId: string; shareDir: string; when: Date;
}
const RUN_ENV = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', LC_ALL: 'C' });
/** git in the owner's real project with hooks off (guest content must never trigger the owner's hooks). */
function gitReal(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024, env: { ...RUN_ENV(), ...env } });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr || r.error?.message || '').trim() };
}

export const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'guest';
export function branchName(guest: string, when: Date, exists: (b: string) => boolean): string {
  const d = when.toISOString().slice(0, 10);
  const base = `share/${slugify(guest)}-${d}`;
  if (!exists(base)) return base;
  for (let n = 2; n < 100; n++) if (!exists(`${base}-${n}`)) return `${base}-${n}`;
  throw new Error('too many branches with this name');
}

/**
 * Put the guest's changes on a NEW branch made from the commit the share started from. Your current branch, working
 * folder and uncommitted work are never touched: the branch is built in a temporary worktree inside ccpocket's share
 * folder, with git hooks turned off, and `git apply --check` runs first against a temporary index.
 */
export function applyToBranch(o: ApplyInput): { branch: string } {
  if (!/^[0-9a-f]{40,64}$/.test(o.baseCommit)) throw new Error('bad base commit');
  if (!gitReal(['rev-parse', '--is-inside-work-tree'], o.project).ok) throw new Error(`${o.project} is no longer a git repository`);
  if (!gitReal(['cat-file', '-e', `${o.baseCommit}^{commit}`], o.project).ok) throw new Error('the commit this share started from is gone from your repository');
  const dir = o.gitPrefix.replace(/\/$/, '');
  const dirArgs = dir ? [`--directory=${dir}`] : [];

  // 1. dry run against the starting commit, in a throwaway index
  const tmp = mkdtempSync(join(o.shareDir, 'apply-'));
  try {
    const env = { GIT_INDEX_FILE: join(tmp, 'index') };
    let r = gitReal(['read-tree', o.baseCommit], o.project, env);
    if (!r.ok) throw new Error(`git read-tree failed: ${r.err}`);
    r = gitReal(['apply', '--check', '--cached', ...dirArgs, o.patchPath], o.project, env);
    if (!r.ok) throw new Error(`the changes do not apply cleanly: ${r.err.split('\n').slice(0, 4).join(' | ')}`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }

  // 2. new branch in a temporary worktree
  const exists = (b: string) => gitReal(['show-ref', '--verify', '--quiet', `refs/heads/${b}`], o.project).ok;
  const branch = branchName(o.guest, o.when, exists);
  if (!gitReal(['check-ref-format', '--branch', branch], o.project).ok) throw new Error(`bad branch name ${branch}`);
  const wt = join(o.shareDir, `apply-wt-${Date.now()}`);
  let r = gitReal(['worktree', 'add', '--quiet', '-b', branch, wt, o.baseCommit], o.project);
  if (!r.ok) throw new Error(`could not create the branch: ${r.err}`);
  try {
    r = gitReal(['apply', '--index', ...dirArgs, o.patchPath], wt);
    if (!r.ok) throw new Error(`could not apply the changes: ${r.err}`);
    const who = gitReal(['config', 'user.email'], wt).out.trim() ? [] : ['-c', 'user.name=ccpocket', '-c', 'user.email=ccpocket@localhost'];
    const guest = o.guest.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 60);
    r = gitReal([...who, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-m', `Changes from ${guest} (ccpocket share ${o.shareId})\n\nMade in a guest session. Review before merging.`], wt);
    if (!r.ok) throw new Error(`could not commit the changes: ${r.err}`);
  } catch (e) {
    gitReal(['worktree', 'remove', '--force', wt], o.project);
    gitReal(['branch', '-D', branch], o.project); // only the branch created a moment ago
    throw e;
  }
  if (!gitReal(['worktree', 'remove', wt], o.project).ok) gitReal(['worktree', 'remove', '--force', wt], o.project);
  if (existsSync(wt)) rmSync(wt, { recursive: true, force: true });
  gitReal(['worktree', 'prune'], o.project);
  return { branch };
}
