import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-path-')));
process.env.CCPOCKET_HOME = join(tmp, 'home');
const { PathError, cleanRel, guestForbidden, listTree, readInside, removeInside, writeForbidden, writeInside } = await import('../src/safe-path');

const root = join(tmp, 'home', 'shares', 's000000000001', 'work');
const outside = join(tmp, 'outside');
const secret = join(outside, 'secret.txt');
const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return e instanceof PathError ? e.code : `other: ${(e as Error).message}`; } };

beforeAll(() => {
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(secret, 'TOP SECRET');
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(root, '.git', 'config'), '[core]\n');
  symlinkSync('src/a.ts', join(root, 'inside-link'));        // a normal link inside the project
  symlinkSync(secret, join(root, 'leak'));                    // a planted link to a file outside
  symlinkSync(outside, join(root, 'outdir'));                 // a planted link to a folder outside
  execFileSync('mkfifo', [join(root, 'pipe')]);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('cleanRel: paths from guests', () => {
  it.each([
    ['src/a.ts', 'ok'], ['a', 'ok'], ['../x', 'escape'], ['src/../../x', 'escape'], ['/etc/passwd', 'escape'], ['C:/x', 'escape'],
    ['', 'bad-path'], ['src//a', 'bad-path'], ['./a', 'bad-path'], ['a/', 'bad-path'], ['a\\b', 'bad-path'], ['a\u0000b', 'bad-path'],
    ['a\nb', 'bad-path'], ['\u001b[2J', 'bad-path'], ['x'.repeat(256), 'bad-path'], [`${'a/'.repeat(600)}b`, 'bad-path'],
  ])('%j → %s', (p, want) => { expect(code(() => cleanRel(p))).toBe(want); });
  it('refuses non-strings', () => { expect(code(() => cleanRel(42))).toBe('bad-path'); expect(code(() => cleanRel(null))).toBe('bad-path'); });
  it('.git is off limits in every spelling', () => {
    for (const p of ['.git', '.git/config', 'sub/.git/hooks/x', '.GIT/config', '.git./x', '.git /x', 'GIT~1/config']) expect(guestForbidden(p), p).toBeTruthy();
    for (const p of ['.gitignore', '.github/x', 'git/x', 'a.git']) expect(guestForbidden(p), p).toBeNull();
  });
  it('nobody may write git hooks, git config or ccpocket\'s own folder (except a guest copy)', () => {
    expect(writeForbidden('/p/.git/hooks/pre-commit')).toBeTruthy();
    expect(writeForbidden('/p/.git/config')).toBeTruthy();
    expect(writeForbidden('/p/sub/.git/hooks/x')).toBeTruthy();
    expect(writeForbidden(join(tmp, 'home', 'device.json'))).toBeTruthy();
    expect(writeForbidden(join(root, 'src', 'a.ts'), root)).toBeNull();
    expect(writeForbidden(join(tmp, 'home', 'device.json'), root)).toBeTruthy(); // outside the copy: still refused
    expect(writeForbidden('/p/src/a.ts')).toBeNull();
  });
});

describe('reading', () => {
  it('reads files and links that stay inside', () => {
    expect(readInside(root, 'src/a.ts', 1000).data.toString()).toContain('const a');
    expect(readInside(root, 'inside-link', 1000).data.toString()).toContain('const a');
  });
  it('refuses links that lead outside, .git, folders, FIFOs (without hanging) and big files', () => {
    expect(code(() => readInside(root, 'leak', 1000))).toBe('escape');
    expect(code(() => readInside(root, 'outdir/secret.txt', 1000))).toBe('escape');
    expect(code(() => readInside(root, '.git/config', 1000))).toBe('forbidden');
    expect(code(() => readInside(root, 'src', 1000))).toBe('not-file');
    expect(code(() => readInside(root, 'pipe', 1000))).toBe('not-file');
    expect(code(() => readInside(root, 'src/a.ts', 3))).toBe('too-large');
    expect(code(() => readInside(root, 'nope', 1000))).toBe('missing');
  });
});

describe('writing and deleting', () => {
  it('creates (exclusively), overwrites, and makes folders', () => {
    expect(writeInside(root, 'new/deep/file.txt', Buffer.from('x'), 'only')).toEqual({ created: true });
    expect(code(() => writeInside(root, 'new/deep/file.txt', Buffer.from('y'), 'only'))).toBe('exists');
    expect(writeInside(root, 'new/deep/file.txt', Buffer.from('longer text'), 'either')).toEqual({ created: false });
    writeInside(root, 'new/deep/file.txt', Buffer.from('ab'), 'never');
    expect(readFileSync(join(root, 'new/deep/file.txt'), 'utf8')).toBe('ab'); // truncated properly
    expect(code(() => writeInside(root, 'missing.txt', Buffer.from('x'), 'never'))).toBe('missing');
  });
  it('never writes through a symlink, into .git, or outside', () => {
    expect(code(() => writeInside(root, 'leak', Buffer.from('pwned'), 'either'))).toBe('escape');
    expect(code(() => writeInside(root, 'outdir/secret.txt', Buffer.from('pwned'), 'either'))).toBe('escape');
    expect(code(() => writeInside(root, 'outdir/new.txt', Buffer.from('pwned'), 'either'))).toBe('escape');
    expect(code(() => writeInside(root, '.git/hooks/pre-commit', Buffer.from('#!/bin/sh'), 'either'))).toBe('forbidden');
    expect(code(() => writeInside(root, '../outside/x', Buffer.from('x'), 'either'))).toBe('escape');
    expect(readFileSync(secret, 'utf8')).toBe('TOP SECRET');
    expect(existsSync(join(outside, 'new.txt'))).toBe(false);
  });
  it('deleting a link removes the link, never its target; no deletes outside or in .git', () => {
    symlinkSync(secret, join(root, 'leak2'));
    removeInside(root, 'leak2');
    expect(existsSync(join(root, 'leak2'))).toBe(false);
    expect(readFileSync(secret, 'utf8')).toBe('TOP SECRET');
    expect(code(() => removeInside(root, 'outdir/secret.txt'))).toBe('escape');
    expect(code(() => removeInside(root, '.git/config'))).toBe('forbidden');
    expect(code(() => removeInside(root, 'new'))).toBe('not-file'); // not empty
    removeInside(root, 'new/deep/file.txt');
    expect(existsSync(join(root, 'new/deep/file.txt'))).toBe(false);
    expect(existsSync(secret)).toBe(true);
  });
});

describe('listing', () => {
  it('lists without .git, shows links as links and does not follow them', () => {
    const { entries } = listTree(root);
    const paths = entries.map((e) => e.path);
    expect(paths).toContain('src/a.ts');
    expect(paths.some((p) => p.startsWith('.git'))).toBe(false);
    expect(entries.find((e) => e.path === 'outdir')?.type).toBe('link');
    expect(paths).not.toContain('outdir/secret.txt');
  });
  it('stops at the cap', () => {
    for (let i = 0; i < 30; i++) writeFileSync(join(root, 'src', `f${i}.txt`), 'x');
    const r = listTree(root, 10);
    expect(r.truncated).toBe(true);
    expect(r.entries).toHaveLength(10);
  });
});

describe('fuzz: random paths never reach outside the copy', () => {
  it('10 000 random paths', () => {
    let seed = 1234567;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const atoms = ['..', '.', '', 'src', 'a.ts', 'leak', 'outdir', '.git', 'config', '/', '\\', '\u0000', '%2e%2e', '…', 'é', ' ', '~', 'secret.txt', 'pipe', 'inside-link'];
    const realRoot = realpathSync(root);
    for (let i = 0; i < 10_000; i++) {
      const n = 1 + Math.floor(rnd() * 6);
      const p = Array.from({ length: n }, () => atoms[Math.floor(rnd() * atoms.length)]).join(rnd() < 0.8 ? '/' : '');
      let clean: string | null = null;
      try { clean = cleanRel(p); } catch (e) { expect(e).toBeInstanceOf(PathError); }
      if (clean !== null) expect(resolve(realRoot, clean).startsWith(realRoot + sep) || resolve(realRoot, clean) === realRoot).toBe(true);
      try { readInside(root, p, 100_000); } catch (e) { expect(e).toBeInstanceOf(Error); }
      if (i % 10 === 0) { try { writeInside(root, p, Buffer.from('fuzz'), 'either'); } catch { /* refused */ } }
    }
    expect(readFileSync(secret, 'utf8')).toBe('TOP SECRET');
    expect(existsSync(join(outside, 'config'))).toBe(false);
  });
});
