import { describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RingBuffer } from '../src/ring';
import { RelayClient } from '../src/relay-client';
import * as gitx from '../src/git';

describe('RingBuffer', () => {
  it('keeps only the newest bytes', () => {
    const r = new RingBuffer(10);
    r.push('aaaaa'); r.push('bbbbb'); r.push('ccccc');
    expect(r.get()).toBe('bbbbbccccc');
    r.push('x'.repeat(50));
    expect(r.get().length).toBe(10);
  });
});

describe('backoff', () => {
  it('grows from ~1s to a 60s cap with jitter', () => {
    expect(RelayClient.backoff(0, () => 1)).toBe(1000);
    expect(RelayClient.backoff(0, () => 0)).toBe(500);
    expect(RelayClient.backoff(3, () => 1)).toBe(8000);
    expect(RelayClient.backoff(20, () => 1)).toBe(60000);
    expect(RelayClient.backoff(20, () => 0)).toBe(30000);
  });
});

describe('git helpers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ccp-git-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t', { cwd: dir });
  it('reports status, commits and lists the log', async () => {
    expect(await gitx.isRepo(dir)).toBe(true);
    writeFileSync(join(dir, 'a.txt'), 'hi');
    let s = await gitx.status(dir);
    expect(s.branch).toBe('main');
    expect(s.files).toEqual([{ path: 'a.txt', index: '?', worktree: '?' }]);
    expect((await gitx.quick(dir))?.changed).toBe(1);
    const c = await gitx.commit(dir, 'first', true);
    expect(c.ok).toBe(true);
    s = await gitx.status(dir);
    expect(s.files).toHaveLength(0);
    expect(s.log[0]?.subject).toBe('first');
    expect(s.branches).toContain('main');
  });
  it('returns git error text unchanged and refuses odd branch names', async () => {
    const r = await gitx.commit(dir, 'nothing', true);
    expect(r.ok).toBe(false);
    expect(r.out + r.err).toMatch(/nothing to commit/);
    expect((await gitx.checkout(dir, '--force')).ok).toBe(false);
    const p = await gitx.push(dir);
    expect(p.ok).toBe(false); // no remote
    expect(p.err.length).toBeGreaterThan(0);
  });
  it('fails cleanly outside a repo', async () => {
    await expect(gitx.status(tmpdir())).rejects.toThrow();
  });
});
