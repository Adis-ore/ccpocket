import { closeSync, existsSync, openSync, readSync, readdirSync, statSync, fstatSync } from 'node:fs';
import { join } from 'node:path';
import type { RecentProject } from '@ccpocket/shared';
import { claudeProjectsDir } from './paths.js';

function readCwd(file: string): string | null {
  try {
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, 64 * 1024));
      readSync(fd, buf, 0, buf.length, 0);
      const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(buf.toString('utf8'));
      return m ? (JSON.parse(`"${m[1]}"`) as string) : null;
    } finally { closeSync(fd); }
  } catch { return null; }
}

/** Folders where Claude Code was used in the last 24 hours (read from session metadata only). */
export function recentProjects(maxAgeMs = 24 * 3600_000, now = Date.now()): RecentProject[] {
  const root = claudeProjectsDir();
  if (!existsSync(root)) return [];
  const out = new Map<string, RecentProject>();
  for (const d of readdirSync(root)) {
    const dir = join(root, d);
    try {
      let newest = { f: '', t: 0 };
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const t = statSync(join(dir, f)).mtimeMs;
        if (t > newest.t) newest = { f, t };
      }
      if (!newest.f || now - newest.t > maxAgeMs) continue;
      const cwd = readCwd(join(dir, newest.f));
      if (!cwd || !existsSync(cwd)) continue;
      const prev = out.get(cwd);
      if (!prev || prev.lastActivity < newest.t) out.set(cwd, { path: cwd, name: cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd, lastActivity: newest.t });
    } catch { /* skip unreadable */ }
  }
  return [...out.values()].sort((a, b) => b.lastActivity - a.lastActivity);
}
