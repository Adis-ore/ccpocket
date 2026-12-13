import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BRAND } from './brand.js';
import { claudeSettingsPath, home } from './paths.js';

type Json = Record<string, unknown>;
interface HookEntry { type?: string; command?: string }
interface Group { matcher?: string; hooks?: HookEntry[] }

/** Stop: a turn finished. StopFailure: a turn ended on a usage limit or an API error. Notification: Claude waits for you. */
export const HOOK_EVENTS = ['Stop', 'StopFailure', 'Notification'] as const;
const isOurs = (h: HookEntry) => typeof h.command === 'string' && h.command.includes(BRAND.hookMarker);

export function hookCommandFor(event: string, node = process.execPath, cli = process.argv[1] ?? 'ccpocket'): string {
  return `"${node}" "${cli}" hook ${event} --tag ${BRAND.hookMarker}`;
}

/** Remove only our entries; drop containers that become empty because of it. */
export function removeOurHooks(settings: Json): Json {
  const out: Json = structuredClone(settings);
  const hooks = out.hooks as Record<string, Group[]> | undefined;
  if (!hooks || typeof hooks !== 'object') return out;
  for (const ev of Object.keys(hooks)) {
    const groups = hooks[ev];
    if (!Array.isArray(groups)) continue;
    const kept: Group[] = [];
    for (const g of groups) {
      if (!Array.isArray(g.hooks)) { kept.push(g); continue; }
      const rest = g.hooks.filter((h) => !isOurs(h));
      if (rest.length === g.hooks.length) kept.push(g);
      else if (rest.length > 0) kept.push({ ...g, hooks: rest });
    }
    if (kept.length) hooks[ev] = kept; else delete hooks[ev];
  }
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return out;
}

/** Idempotent: strips any previous copy of our hooks, then appends fresh ones. Other hooks stay untouched. */
export function addOurHooks(settings: Json, commandFor = (e: string) => hookCommandFor(e)): Json {
  const out = removeOurHooks(settings);
  const hooks = ((out.hooks as Record<string, Group[]> | undefined) ??= {});
  for (const ev of HOOK_EVENTS) {
    const list = (hooks[ev] ??= []);
    list.push({ hooks: [{ type: 'command', command: commandFor(ev) }] });
  }
  return out;
}

/** Minimal line diff (LCS) for showing the user what will change. */
export function lineDiff(a: string, b: string): string {
  const x = a.split('\n'), y = b.split('\n');
  const dp = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--)
    dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: string[] = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { out.push('  ' + x[i]); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push('- ' + x[i++]);
    else out.push('+ ' + y[j++]);
  }
  while (i < x.length) out.push('- ' + x[i++]);
  while (j < y.length) out.push('+ ' + y[j++]);
  return out.filter((l) => l.startsWith('+') || l.startsWith('-')).join('\n');
}

const stateFile = () => join(home(), 'hooks-state.json');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
interface State { originalText: string | null; backupPath: string | null; writtenSha: string }

function readSettingsText(): string | null {
  const p = claudeSettingsPath();
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}
function parseSettings(text: string | null): Json {
  if (text === null || text.trim() === '') return {};
  const v = JSON.parse(text) as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('settings.json is not a JSON object');
  return v as Json;
}

export interface HookPlan { path: string; before: string; after: string; diff: string; changed: boolean }

export function planInstall(commandFor?: (e: string) => string): HookPlan {
  const before = readSettingsText();
  const next = addOurHooks(parseSettings(before), commandFor);
  const after = JSON.stringify(next, null, 2) + '\n';
  return { path: claudeSettingsPath(), before: before ?? '', after, diff: lineDiff(before ?? '', after), changed: (before ?? '') !== after };
}

/** Write the plan: timestamped backup first, original text remembered for an exact restore. */
export function applyInstall(plan: HookPlan): { backupPath: string | null } {
  const p = plan.path;
  mkdirSync(dirname(p), { recursive: true });
  const existed = existsSync(p);
  let backupPath: string | null = null;
  if (existed) {
    backupPath = `${p}.ccpocket-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(p, backupPath);
  }
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  // Keep the *first* original so repeated installs never overwrite the true original.
  let prior: State | null = null;
  try { prior = JSON.parse(readFileSync(stateFile(), 'utf8')) as State; } catch { /* first install */ }
  const state: State = prior && existsSync(p) && prior.writtenSha === sha(readFileSync(p, 'utf8'))
    ? { ...prior, writtenSha: sha(plan.after) }
    : { originalText: existed ? readFileSync(p, 'utf8') : null, backupPath, writtenSha: sha(plan.after) };
  writeFileSync(p, plan.after);
  writeFileSync(stateFile(), JSON.stringify(state, null, 2), { mode: 0o600 });
  return { backupPath };
}

/** Restore the user's settings: the exact original if untouched since, otherwise remove only our entries. */
export function uninstallHooks(): 'restored-original' | 'removed-ours' | 'nothing' {
  const p = claudeSettingsPath();
  const cur = readSettingsText();
  let state: State | null = null;
  try { state = JSON.parse(readFileSync(stateFile(), 'utf8')) as State; } catch { /* none */ }
  if (cur === null) return 'nothing';
  if (state && sha(cur) === state.writtenSha) {
    if (state.originalText === null) unlinkSync(p); else writeFileSync(p, state.originalText);
    try { unlinkSync(stateFile()); } catch { /* */ }
    return 'restored-original';
  }
  const cleaned = removeOurHooks(parseSettings(cur));
  const text = JSON.stringify(cleaned, null, 2) + '\n';
  if (text === cur) return 'nothing';
  writeFileSync(p, text);
  try { unlinkSync(stateFile()); } catch { /* */ }
  return 'removed-ours';
}
