import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPlugins, makeContext, runPlugin } from '../src/plugins.js';
import { relaySpec } from '../src/lifecycle.js';

function plugin(root: string, id: string, manifest: unknown, code = 'export async function run(a, v) { return { text: a + ":" + JSON.stringify(v) }; }') {
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(join(root, id, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(root, id, 'index.js'), code);
}
const ctx = () => makeContext('/x', { log() {}, addProject: () => ({ ok: true }), startSession: () => 'p1', sendInput: () => false });

describe('plugins', () => {
  it('loads valid plugins and reports bad ones without throwing', () => {
    const root = mkdtempSync(join(tmpdir(), 'ccp-plug-'));
    plugin(root, 'good', { name: 'Good', actions: [{ id: 'go', label: 'Go', fields: [{ name: 'idea', label: 'Idea', kind: 'textarea', required: true }] }] });
    plugin(root, 'bad', { nope: true });
    plugin(root, 'Escape', { name: 'x', actions: [] });
    const r = loadPlugins(root);
    expect(r.plugins.map((p) => p.info.id)).toEqual(['good']);
    expect(r.problems).toHaveLength(2);
  });
  it('returns nothing when the folder does not exist', () => {
    expect(loadPlugins('/definitely/not/here').plugins).toEqual([]);
  });
  it('runs an action with cleaned values and enforces required fields', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ccp-plug-'));
    plugin(root, 'good', { name: 'Good', actions: [{ id: 'go', label: 'Go', fields: [{ name: 'idea', label: 'Idea', required: true }] }] });
    const p = loadPlugins(root).plugins[0]!;
    await expect(runPlugin(p, 'go', { idea: '  ' }, ctx())).rejects.toThrow(/required/);
    await expect(runPlugin(p, 'nope', {}, ctx())).rejects.toThrow(/unknown action/);
    const r = await runPlugin(p, 'go', { idea: ' hi ', extra: 'ignored' }, ctx());
    expect(r.text).toBe('go:{"idea":"hi"}');
  });
  it('refuses a main file outside the plugin folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'ccp-plug-'));
    plugin(root, 'evil', { name: 'E', main: '../../x.js', actions: [] });
    expect(loadPlugins(root).problems[0]).toMatch(/inside the plugin folder/);
  });
});

describe('relay service spec', () => {
  it('lets systemd read the env file on linux', () => {
    const s = relaySpec('/h/relay.env', 'linux');
    expect(s.envFile).toBe('/h/relay.env');
    expect(s.exec.some((a) => a.startsWith('--env-file'))).toBe(false);
  });
  it('has node load the env file on macOS and Windows', () => {
    for (const platform of ['darwin', 'win32']) {
      const s = relaySpec('/h/relay.env', platform);
      expect(s.envFile).toBeUndefined();
      expect(s.exec).toContain('--env-file=/h/relay.env');
    }
  });
});
