import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { PluginInfo } from '@ccpocket/shared';
import { home } from './paths.js';

/**
 * Optional plugins live in ~/.ccpocket/plugins/<id>/ (nothing ships with ccpocket):
 *   plugin.json  { "name": "...", "actions": [{ "id", "label", "fields": [{ "name", "label", "kind" }] }] }
 *   index.js     export async function run(actionId, values, ctx) { return { text, projectId } }
 * A plugin is code that runs with your user's rights on your PC. Install only plugins you wrote or trust.
 * The phone can only trigger actions the manifest declares, and each run needs a fresh passkey check.
 */
export const pluginsDir = () => process.env.CCPOCKET_PLUGINS_DIR ?? join(home(), 'plugins');

export interface PluginContext {
  pluginDir: string;
  homeDir: string;
  log(msg: string): void;
  /** Save a folder as a project (shows up on the phone). */
  addProject(path: string): { ok: boolean; id?: string; error?: string };
  /** Save the folder and start a Claude Code session there. `prompt` becomes Claude's first message (keep it short, one line). Returns the project id. */
  startSession(path: string, prompt?: string): string;
  /** Type a message + Enter into a running session. Returns false when no session is running for that project. */
  sendInput(projectId: string, text: string): boolean;
}
export interface PluginResult { text?: string; projectId?: string }

const Manifest = PluginInfo.omit({ id: true }).extend({ main: z.string().default('index.js') });
export interface LoadedPlugin { info: PluginInfo; dir: string; main: string }

export function loadPlugins(dir = pluginsDir()): { plugins: LoadedPlugin[]; problems: string[] } {
  const plugins: LoadedPlugin[] = [];
  const problems: string[] = [];
  if (!existsSync(dir)) return { plugins, problems };
  for (const id of readdirSync(dir).sort()) {
    const pdir = join(dir, id);
    try {
      if (!statSync(pdir).isDirectory() || !existsSync(join(pdir, 'plugin.json'))) continue;
      const m = Manifest.parse(JSON.parse(readFileSync(join(pdir, 'plugin.json'), 'utf8')));
      const info = PluginInfo.parse({ id, name: m.name, description: m.description, actions: m.actions });
      if (m.main.includes('..') || m.main.startsWith('/')) throw new Error('main must be inside the plugin folder');
      plugins.push({ info, dir: pdir, main: join(pdir, m.main) });
    } catch (e) { problems.push(`${id}: ${(e as Error).message.split('\n')[0]}`); }
  }
  return { plugins, problems };
}

export async function runPlugin(p: LoadedPlugin, actionId: string, values: Record<string, string>, ctx: PluginContext): Promise<PluginResult> {
  const action = p.info.actions.find((a) => a.id === actionId);
  if (!action) throw new Error(`unknown action "${actionId}"`);
  const clean: Record<string, string> = {};
  for (const f of action.fields) {
    const v = (values[f.name] ?? '').trim();
    if (f.required && !v) throw new Error(`"${f.label}" is required`);
    clean[f.name] = v;
  }
  const mod = (await import(`${pathToFileURL(p.main).href}?v=${statSync(p.main).mtimeMs}`)) as { run?: (a: string, v: Record<string, string>, c: PluginContext) => Promise<PluginResult | void> | PluginResult | void };
  if (typeof mod.run !== 'function') throw new Error('plugin has no exported run() function');
  const out = await Promise.race([
    Promise.resolve(mod.run(actionId, clean, ctx)),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('plugin took longer than 60 s')), 60_000)),
  ]);
  return out ?? {};
}

export const makeContext = (pluginDir: string, rest: Omit<PluginContext, 'pluginDir' | 'homeDir'>): PluginContext => ({ pluginDir, homeDir: homedir(), ...rest });
