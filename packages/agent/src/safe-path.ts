import {
  closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync,
  readSync, realpathSync, rmdirSync, statSync, unlinkSync, writeSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { home, sharesDir } from './paths.js';

/**
 * Path rules for anything the agent reads or writes on someone else's behalf (guests, and later anything from the phone).
 *
 * - Paths from outside are relative, use "/" and may not contain "..", empty parts, control characters or backslashes.
 * - Results must stay inside the root after following symlinks (realpath), checked on the file that was actually opened.
 * - Writes and deletes never pass through a symlink. On Linux every folder on the way is opened one by one through
 *   /proc/self/fd (like openat with O_NOFOLLOW), so a symlink swapped in by a guest mid-request cannot redirect us.
 * - New files are created with O_EXCL (never through an existing file or link), existing files are opened without
 *   truncating until we know where we are.
 * - .git is off limits to guests; nobody may write to .git/hooks, .git/config or ccpocket's own folder.
 */
export type PathErrorCode = 'bad-path' | 'forbidden' | 'escape' | 'missing' | 'not-file' | 'too-large' | 'exists';
export class PathError extends Error {
  constructor(message: string, readonly code: PathErrorCode) { super(message); }
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const LINUX = process.platform === 'linux' && existsSync('/proc/self/fd');
const errno = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** A clean relative POSIX path from untrusted input, or a PathError. */
export function cleanRel(p: unknown): string {
  if (typeof p !== 'string' || !p || p.length > 1024) throw new PathError('invalid path', 'bad-path');
  if (CONTROL.test(p) || p.includes('\\')) throw new PathError('invalid characters in path', 'bad-path');
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) throw new PathError('absolute paths are not allowed', 'escape');
  const parts = p.split('/');
  for (const part of parts) {
    if (part === '..') throw new PathError('".." is not allowed in paths', 'escape');
    if (part === '' || part === '.') throw new PathError('invalid path', 'bad-path');
    if (Buffer.byteLength(part) > 255) throw new PathError('name too long', 'bad-path');
  }
  return parts.join('/');
}

/** Guests may never see or touch git's own folder (hooks and config there run code on whoever uses the repo). */
export function guestForbidden(rel: string): string | null {
  for (const part of rel.split('/')) {
    const p = part.toLowerCase().replace(/[. ]+$/, '');
    if (p === '.git' || p === 'git~1') return 'the .git folder is off limits';
  }
  return null;
}

const realOr = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };

/**
 * Writes nobody may make through ccpocket: git hooks and config (code that runs later) and ccpocket's own data.
 * The one exception inside ccpocket's folder is a guest sandbox copy (shares/<id>/work), passed as `sandboxRoot`.
 */
export function writeForbidden(absPath: string, sandboxRoot?: string): string | null {
  const p = resolve(absPath);
  const own = realOr(home());
  const inSandbox = sandboxRoot !== undefined && within(realOr(sharesDir()), realOr(sandboxRoot)) && within(realOr(sandboxRoot), p);
  if (!inSandbox && (within(own, p) || within(resolve(home()), p))) return "ccpocket's own folder cannot be written to";
  const parts = p.split(sep).map((x) => x.toLowerCase());
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] !== '.git') continue;
    const next = parts[i + 1];
    if (next === 'hooks' || next === 'config') return `writing to .git/${next} is not allowed`;
  }
  return null;
}

export const within = (root: string, p: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** Where an open descriptor really points (Linux), so we check the file we actually opened, not a name. */
function fdPath(fd: number): string | null {
  if (!LINUX) return null;
  try { return readlinkSync(`/proc/self/fd/${fd}`); } catch { return null; }
}

function realRootOf(root: string): string {
  try { return realpathSync(root); } catch { throw new PathError('the shared folder is gone', 'missing'); }
}

/** Real path of an existing entry under root (symlinks followed); refuses anything that ends up outside. */
export function realInside(root: string, rel: string): string {
  const realRoot = realRootOf(root);
  let real: string;
  try { real = realpathSync(join(realRoot, rel)); } catch { throw new PathError('not found', 'missing'); }
  if (!within(realRoot, real)) throw new PathError('this path points outside the shared folder', 'escape');
  return real;
}

/** Opens the folders of `parts` one at a time without following symlinks; returns the last folder's descriptor (Linux). */
function openDirChain(realRoot: string, parts: string[], create: boolean): number {
  let fd = openSync(realRoot, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    for (const part of parts) {
      const p = `/proc/self/fd/${fd}/${part}`;
      let next: number;
      try { next = openSync(p, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
      catch (e) {
        const c = errno(e);
        if (c === 'ENOENT' && create) { mkdirSync(p, { mode: 0o755 }); next = openSync(p, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
        else if (c === 'ENOENT') throw new PathError('not found', 'missing');
        else if (c === 'ELOOP' || c === 'ENOTDIR') throw new PathError(`"${part}" is a symbolic link or not a folder`, 'escape');
        else throw e;
      }
      closeSync(fd);
      fd = next;
    }
    return fd;
  } catch (e) { closeSync(fd); throw e; }
}

/** Fallback without /proc: walk with lstat (refuses symlinks; a tiny race remains, see docs/threat-model.md). */
function walkDirsPortable(realRoot: string, parts: string[], create: boolean): string {
  let dir = realRoot;
  for (const part of parts) {
    const next = join(dir, part);
    let st: ReturnType<typeof lstatSync> | null = null;
    try { st = lstatSync(next); } catch { st = null; }
    if (!st) {
      if (!create) throw new PathError('not found', 'missing');
      mkdirSync(next, { mode: 0o755 });
    } else if (st.isSymbolicLink() || !st.isDirectory()) throw new PathError(`"${part}" is a symbolic link or not a folder`, 'escape');
    dir = next;
  }
  return dir;
}

/** Reads a regular file under root. The opened descriptor is checked, so a symlink swapped in meanwhile cannot leak a file from outside. */
export function readInside(root: string, rel: string, maxBytes: number, isForbidden: (r: string) => string | null = guestForbidden): { data: Buffer; size: number; mtimeMs: number } {
  const clean = cleanRel(rel);
  const why = isForbidden(clean); if (why) throw new PathError(why, 'forbidden');
  const realRoot = realRootOf(root);
  const path = realInside(realRoot, clean);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK); // non-blocking: a FIFO must not hang us
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new PathError('not a file', 'not-file');
    const where = fdPath(fd);
    if (where !== null ? !within(realRoot, where) : (() => { const again = statSync(path); return again.ino !== st.ino || again.dev !== st.dev; })()) {
      throw new PathError('this path points outside the shared folder', 'escape');
    }
    if (st.size > maxBytes) throw new PathError('file too large', 'too-large');
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) { const n = readSync(fd, buf, off, st.size - off, off); if (n <= 0) break; off += n; }
    return { data: buf.subarray(0, off), size: st.size, mtimeMs: st.mtimeMs };
  } finally { closeSync(fd); }
}

/**
 * Writes a file under root. create: 'never' = must exist, 'only' = must not exist (O_EXCL), 'either'.
 * Missing folders are created. Never writes through a symlink.
 */
export function writeInside(root: string, rel: string, data: Buffer, create: 'never' | 'only' | 'either', isForbidden: (r: string) => string | null = guestForbidden): { created: boolean } {
  const clean = cleanRel(rel);
  const why = isForbidden(clean); if (why) throw new PathError(why, 'forbidden');
  const realRoot = realRootOf(root);
  const blocked = writeForbidden(join(realRoot, clean), realRoot); if (blocked) throw new PathError(blocked, 'forbidden');
  const parts = clean.split('/');
  const name = parts.pop()!;
  let dirFd: number | null = null;
  let target: string;
  if (LINUX) { dirFd = openDirChain(realRoot, parts, create !== 'never'); target = `/proc/self/fd/${dirFd}/${name}`; }
  else target = join(walkDirsPortable(realRoot, parts, create !== 'never'), name);
  try {
    let fd: number; let created = false;
    try {
      fd = openSync(target, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); // no O_TRUNC yet
      if (create === 'only') { closeSync(fd); throw new PathError('a file with that name already exists', 'exists'); }
    } catch (e) {
      if (e instanceof PathError) throw e;
      const c = errno(e);
      if (c === 'ELOOP' || c === 'EMLINK') throw new PathError('symbolic links cannot be changed', 'escape');
      if (c === 'EISDIR') throw new PathError('that is a folder', 'not-file');
      if (c !== 'ENOENT') throw e;
      if (create === 'never') throw new PathError('not found', 'missing');
      fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
      created = true;
    }
    try {
      const st = fstatSync(fd);
      const where = fdPath(fd);
      const outside = !st.isFile() || (where !== null && !within(realRoot, where));
      if (outside) {
        if (created && where) { try { unlinkSync(where); } catch { /* best effort */ } }
        throw new PathError('this path points outside the shared folder', 'escape');
      }
      ftruncateSync(fd, 0);
      let off = 0;
      while (off < data.length) off += writeSync(fd, data, off, data.length - off, off);
    } finally { closeSync(fd); }
    return { created };
  } finally { if (dirFd !== null) closeSync(dirFd); }
}

/** Deletes a file (or an empty folder) under root. A symlink is removed itself; its target is never touched. */
export function removeInside(root: string, rel: string, isForbidden: (r: string) => string | null = guestForbidden): void {
  const clean = cleanRel(rel);
  const why = isForbidden(clean); if (why) throw new PathError(why, 'forbidden');
  const realRoot = realRootOf(root);
  const parts = clean.split('/');
  const name = parts.pop()!;
  let dirFd: number | null = null;
  let target: string;
  if (LINUX) { dirFd = openDirChain(realRoot, parts, false); target = `/proc/self/fd/${dirFd}/${name}`; }
  else target = join(walkDirsPortable(realRoot, parts, false), name);
  try {
    let st;
    try { st = lstatSync(target); } catch { throw new PathError('not found', 'missing'); }
    if (st.isDirectory()) {
      try { rmdirSync(target); } catch (e) { throw errno(e) === 'ENOTEMPTY' ? new PathError('the folder is not empty', 'not-file') : e; }
    } else unlinkSync(target);
  } finally { if (dirFd !== null) closeSync(dirFd); }
}

export interface TreeEntry { path: string; type: 'file' | 'dir' | 'link'; size: number }

/** Lists everything under root without following symlinks (and without .git). Capped so a huge tree cannot stall us. */
export function listTree(root: string, maxEntries = 5000, maxDepth = 30): { entries: TreeEntry[]; truncated: boolean } {
  const realRoot = realRootOf(root);
  const entries: TreeEntry[] = [];
  let truncated = false;
  const walk = (dirPath: string, rel: string, depth: number) => {
    if (truncated) return;
    let list: import('node:fs').Dirent[];
    try { list = readdirSync(dirPath, { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const d of list) {
      if (entries.length >= maxEntries) { truncated = true; return; }
      if (CONTROL.test(d.name)) continue; // names that could confuse a terminal or the UI are hidden
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      if (guestForbidden(childRel)) continue;
      if (d.isSymbolicLink()) { entries.push({ path: childRel, type: 'link', size: 0 }); continue; }
      if (d.isDirectory()) {
        entries.push({ path: childRel, type: 'dir', size: 0 });
        if (depth >= maxDepth) continue;
        if (LINUX) {
          let fd: number;
          try { fd = openSync(`${dirPath}/${d.name}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch { continue; }
          try { walk(`/proc/self/fd/${fd}`, childRel, depth + 1); } finally { closeSync(fd); }
        } else walk(join(dirPath, d.name), childRel, depth + 1);
      } else if (d.isFile()) {
        let size = 0;
        try { size = lstatSync(join(dirPath, d.name)).size; } catch { /* vanished */ }
        entries.push({ path: childRel, type: 'file', size });
      }
    }
  };
  if (LINUX) {
    const fd = openSync(realRoot, constants.O_RDONLY | constants.O_DIRECTORY);
    try { walk(`/proc/self/fd/${fd}`, '', 0); } finally { closeSync(fd); }
  } else walk(realRoot, '', 0);
  return { entries, truncated };
}

/** Total bytes under a folder (no symlinks followed, capped walk) — for the per-share disk quota. */
export function folderBytes(root: string, maxEntries = 200_000): number {
  let total = 0; let seen = 0;
  const walk = (dir: string) => {
    let list: import('node:fs').Dirent[];
    try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of list) {
      if (++seen > maxEntries) return;
      const p = join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (d.isFile()) { try { total += lstatSync(p).size; } catch { /* vanished */ } }
    }
  };
  walk(root);
  return total;
}

export { basename, dirname };
