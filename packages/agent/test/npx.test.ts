import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installGlobally, isNpxCache } from '../src/npx.js';
import type { Run } from '../src/update.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('npx hand-off', () => {
  it('spots npx cache paths on every system', () => {
    expect(isNpxCache('/home/a/.npm/_npx/3b2f/node_modules/ccpocket/agent/dist/cli.js')).toBe(true);
    expect(isNpxCache('C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\3b2f\\node_modules\\ccpocket\\agent\\dist\\cli.js')).toBe(true);
    expect(isNpxCache('/usr/lib/node_modules/ccpocket/agent/dist/cli.js')).toBe(false);
    expect(isNpxCache('/home/a/src/ccpocket/packages/agent/dist/cli.js')).toBe(false);
  });

  it('installs exactly this version globally and returns the lasting cli path', () => {
    const root = mkdtempSync(join(tmpdir(), 'ccp-npx-')); dirs.push(root);
    mkdirSync(join(root, 'pkg/agent/dist'), { recursive: true });
    writeFileSync(join(root, 'pkg/agent/dist/cli.js'), '');
    const calls: string[] = [];
    const run: Run = (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { status: 0, stdout: args[0] === 'root' ? `${root}\n` : '', stderr: '' }; };
    const r = installGlobally('1.2.3', run, 'pkg');
    expect(r).toEqual({ ok: true, cli: join(root, 'pkg/agent/dist/cli.js') });
    expect(calls[0]).toBe('npm install -g --no-fund --no-audit pkg@1.2.3');
  });

  it('never suggests sudo when the global folder is not writable', () => {
    const run: Run = () => ({ status: 1, stdout: '', stderr: 'npm error code EACCES\nnpm error permission denied' });
    const r = installGlobally('1.2.3', run, 'pkg');
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.note).toContain('npm config set prefix'); expect(r.note).toContain('Do not use sudo'); }
  });

  it('refuses a version that is not a version number', () => {
    const run: Run = () => { throw new Error('must not run'); };
    expect(installGlobally('latest; rm -rf ~', run, 'pkg').ok).toBe(false);
  });
});
