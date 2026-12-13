import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ccp-hooks-'));
process.env.CCPOCKET_HOME = join(dir, 'home');
process.env.CCPOCKET_CLAUDE_SETTINGS = join(dir, 'settings.json');
const H = await import('../src/hooks');
const file = process.env.CCPOCKET_CLAUDE_SETTINGS!;
const cmd = (e: string) => H.hookCommandFor(e, '/usr/bin/node', '/x/cli.js');

const ORIGINAL = JSON.stringify({
  model: 'opus',
  permissions: { allow: ['Bash(ls)'] },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check.sh' }] }] },
}, null, 4) + '\n';

describe('hooks merge', () => {
  it('adds ours next to the user hooks and is idempotent', () => {
    const base = JSON.parse(ORIGINAL);
    const once = H.addOurHooks(base, cmd) as { hooks: Record<string, unknown[]>; model: string };
    const twice = H.addOurHooks(once as never, cmd);
    expect(twice).toEqual(once);
    expect(once.hooks.Stop).toHaveLength(2);
    expect(once.hooks.Notification).toHaveLength(1);
    expect(once.hooks.StopFailure).toHaveLength(1);
    expect(once.hooks.PreToolUse).toEqual(base.hooks.PreToolUse);
    expect(once.model).toBe('opus');
  });
  it('removing ours returns exactly the user config, including when nothing else existed', () => {
    const base = JSON.parse(ORIGINAL);
    expect(H.removeOurHooks(H.addOurHooks(base, cmd))).toEqual(base);
    expect(H.removeOurHooks(H.addOurHooks({}, cmd))).toEqual({});
  });
  it('shows a diff', () => {
    expect(H.lineDiff('a\nb', 'a\nc')).toBe('- b\n+ c');
  });
});

describe('install / uninstall on disk', () => {
  beforeEach(() => { try { H.uninstallHooks(); } catch { /* */ } });
  it('backs up, writes, and restores the original text byte for byte', () => {
    writeFileSync(file, ORIGINAL);
    const plan = H.planInstall(cmd);
    expect(plan.changed).toBe(true);
    expect(plan.diff).toContain('ccpocket-managed');
    const { backupPath } = H.applyInstall(plan);
    expect(backupPath && readFileSync(backupPath, 'utf8')).toBe(ORIGINAL);
    expect(readdirSync(dir).some((f) => f.includes('ccpocket-backup'))).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('ccpocket-managed');
    // installing again changes nothing
    expect(H.planInstall(cmd).changed).toBe(false);
    expect(H.uninstallHooks()).toBe('restored-original');
    expect(readFileSync(file, 'utf8')).toBe(ORIGINAL);
  });
  it('keeps user edits made after install and removes only ours', () => {
    writeFileSync(file, ORIGINAL);
    H.applyInstall(H.planInstall(cmd));
    const cur = JSON.parse(readFileSync(file, 'utf8')); cur.theme = 'dark';
    writeFileSync(file, JSON.stringify(cur, null, 2));
    expect(H.uninstallHooks()).toBe('removed-ours');
    const after = JSON.parse(readFileSync(file, 'utf8'));
    expect(after.theme).toBe('dark');
    expect(JSON.stringify(after.hooks)).not.toContain('ccpocket-managed');
    expect(after.hooks.Stop[0].hooks[0].command).toBe('echo mine');
  });
  it('removes the file again if there was none before', () => {
    if (existsSync(file)) writeFileSync(file, '');
    require('node:fs').rmSync(file, { force: true });
    H.applyInstall(H.planInstall(cmd));
    expect(existsSync(file)).toBe(true);
    expect(H.uninstallHooks()).toBe('restored-original');
    expect(existsSync(file)).toBe(false);
  });
  it('refuses invalid JSON instead of overwriting it', () => {
    writeFileSync(file, '{ not json');
    expect(() => H.planInstall(cmd)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{ not json');
  });
});
