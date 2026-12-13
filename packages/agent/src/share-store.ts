import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ShareMode, ShareState } from '@ccpocket/shared';
import { sharesDir } from './paths.js';

/** share.json: what a share is and where it stands. Invite tokens and codes are never written to disk (memory only). */
export const ShareMeta = z.object({
  id: z.string().regex(/^s[0-9a-f]{12}$/),
  project: z.string(),
  projectName: z.string(),
  guest: z.string().max(60),
  mode: ShareMode,
  createdAt: z.number(),
  expiresAt: z.number(),
  startedAt: z.number().nullable().default(null),
  state: ShareState,
  endedAt: z.number().nullable().default(null),
  endReason: z.string().nullable().default(null),
  git: z.boolean(),
  baseCommit: z.string().nullable(),
  baseBranch: z.string().nullable(),
  gitPrefix: z.string().default(''),
  snapshotCommit: z.string(),
  excluded: z.array(z.object({ path: z.string(), why: z.string() })).default([]),
  image: z.string(),
  network: z.boolean().default(false),
  joined: z.boolean().default(false),
  patch: z.object({ files: z.number(), bytes: z.number(), at: z.number() }).nullable().default(null),
  appliedBranch: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
});
export type ShareMeta = z.infer<typeof ShareMeta>;

export const SHARE_ID = /^s[0-9a-f]{12}$/;
export const newShareId = () => `s${randomBytes(6).toString('hex')}`;
export function shareDirOf(id: string): string {
  if (!SHARE_ID.test(id)) throw new Error(`not a share id: ${id}`);
  return join(sharesDir(), id);
}
export const patchPathOf = (id: string) => join(shareDirOf(id), 'changes.patch');
export const eventsPathOf = (id: string) => join(shareDirOf(id), 'events.jsonl');

export function loadShare(id: string): ShareMeta | null {
  const p = join(shareDirOf(id), 'share.json');
  if (!existsSync(p)) return null;
  return ShareMeta.parse(JSON.parse(readFileSync(p, 'utf8'))); // a damaged file is an error, not "no share"
}
export function saveShare(m: ShareMeta): void {
  const dir = shareDirOf(m.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `share.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(m, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, join(dir, 'share.json'));
}
export function listShares(): ShareMeta[] {
  const root = sharesDir();
  if (!existsSync(root)) return [];
  const out: ShareMeta[] = [];
  for (const id of readdirSync(root)) {
    if (!SHARE_ID.test(id)) continue;
    try { const m = loadShare(id); if (m) out.push(m); } catch { /* damaged: shown by `ccpocket share list` as unreadable */ }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}
/** Remove a share's folder (the sandbox copy, snapshot and patch). Only ever inside ~/.ccpocket/shares/<id>. */
export function deleteShareFiles(id: string, keep: string[] = []): void {
  const dir = shareDirOf(id);
  if (!existsSync(dir)) return;
  if (!keep.length) { rmSync(dir, { recursive: true, force: true }); return; }
  for (const name of readdirSync(dir)) if (!keep.includes(name)) rmSync(join(dir, name), { recursive: true, force: true });
}

export const parseDuration = (s: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)\s*(m|min|h|hr|hours?)?$/i.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Math.round(/^m/i.test(m[2] ?? 'h') ? n * 60_000 : n * 3_600_000);
};
export const MAX_SHARE_MS = 8 * 3_600_000;
export const DEFAULT_SHARE_MS = 2 * 3_600_000;
