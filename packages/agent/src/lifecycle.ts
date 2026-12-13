import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomToken } from '@ccpocket/shared';
import { localCall } from './local-client.js';
import { uninstallHooks } from './hooks.js';
import { home, logDir } from './paths.js';
import { controlService, hasServiceManager, installService, removeService, serviceInstalled, type ServiceSpec } from './svc.js';
import { loadConfig, saveConfig } from './store.js';
import { FIX, tailscaleInfo, tailscaleServe } from './tailscale.js';

const cliPath = () => process.argv[1] ?? 'ccpocket';
const here = () => dirname(cliPath());
export const serverEntry = () => process.env.CCPOCKET_SERVER_JS ?? resolve(here(), '../../server/dist/main.js');
export const webDist = () => process.env.CCPOCKET_WEB_DIST ?? resolve(here(), '../../web/dist');
/** The guest page (file tree, editor, terminal) is a separate small build: it shares nothing with the owner's app. */
export const guestUiDir = () => process.env.CCPOCKET_GUEST_UI ?? resolve(here(), '../../web/dist-guest');
export const vsixPath = () => process.env.CCPOCKET_VSIX ?? resolve(here(), '../assets/ccpocket.vsix');
export const EXT_ID = 'ccpocket.ccpocket-vscode';

export const agentSpec = (localRelay: boolean): ServiceSpec => ({
  name: 'ccpocket', description: 'ccpocket agent (phone remote for Claude Code)',
  exec: [process.execPath, cliPath(), 'run'],
  // services do not get the login shell PATH: remember it so `claude`, `git` and `code` are found
  env: { PATH: process.env.PATH ?? '', ...(process.env.CCPOCKET_HOME ? { CCPOCKET_HOME: process.env.CCPOCKET_HOME } : {}) },
  after: localRelay ? ['ccpocket-relay'] : [],
});
/** systemd reads the env file itself; launchd and Task Scheduler cannot, so node loads it (--env-file, Node 20.6+). */
export const relaySpec = (envFile: string, platform: string = process.platform): ServiceSpec => ({
  name: 'ccpocket-relay', description: 'ccpocket relay (local, published with Tailscale Serve)',
  exec: platform === 'linux' ? [process.execPath, serverEntry()] : [process.execPath, `--env-file=${envFile}`, serverEntry()],
  ...(platform === 'linux' ? { envFile } : {}),
});

export async function serviceUp(): Promise<boolean> { return localCall('GET', '/status').then(() => true).catch(() => false); }

/** Start the agent via the service manager if installed, otherwise as a detached background process. */
export async function startAgent(): Promise<void> {
  if (await serviceUp()) return;
  if (!controlService('ccpocket', 'start').ok) {
    spawn(process.execPath, [cliPath(), 'run'], { detached: true, stdio: 'ignore' }).unref();
  }
  for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 250)); if (await serviceUp()) return; }
  throw new Error('the agent did not start; run `ccpocket run` in a terminal to see why, or `ccpocket logs`');
}

/** Install the agent as an autostart service (best effort; falls back to a detached process). */
export function installAgentService(localRelay: boolean): string {
  if (!hasServiceManager()) return 'No service manager found: the agent runs now but will not autostart after reboot.';
  const r = installService(agentSpec(localRelay));
  return r.ok ? `Autostart service installed (${r.note}).` : `Could not install the service: ${r.note}. The agent will still run until reboot.`;
}

export function installExtension(): string {
  if (process.env.CCPOCKET_SKIP_EXTENSION === '1') return 'VS Code extension step skipped.';
  const vsix = vsixPath();
  if (!existsSync(vsix)) return `VS Code extension file not found (${vsix}); skipped.`;
  try { execFileSync('code', ['--install-extension', vsix, '--force'], { stdio: 'ignore', timeout: 120_000 }); return 'VS Code extension installed (reload open VS Code windows).'; }
  catch { return 'Could not run the `code` command. Install the extension later with: code --install-extension ' + vsix; }
}

export async function waitHttp(url: string, tries = 60): Promise<boolean> {
  for (let i = 0; i < tries; i++) { try { if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return true; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  return false;
}

/** Everything for the free default: relay on 127.0.0.1 + Tailscale Serve. Returns messages to show. */
export async function setupLocalRelay(opts: { port: number; origin?: string }): Promise<string[]> {
  const msgs: string[] = [];
  const ts = tailscaleInfo();
  let origin = opts.origin;
  if (!origin) {
    if (!ts.installed) throw new Error(`Tailscale is not installed.\n  ${FIX.install}`);
    if (!ts.running || !ts.dnsName) throw new Error(`Tailscale is not logged in (${ts.backendState ?? 'stopped'}).\n  ${FIX.login}`);
    if (!ts.httpsEnabled) throw new Error(`HTTPS certificates are not enabled for your tailnet.\n  ${FIX.https}`);
    origin = `https://${ts.dnsName}`;
  }
  const rpId = new URL(origin).hostname;
  const envFile = join(home(), 'relay.env');
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  let secret = '';
  try { secret = /^SESSION_SECRET=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1] ?? ''; } catch { /* first run */ }
  secret ||= randomToken(48);
  writeFileSync(envFile, [`PORT=${opts.port}`, 'HOST=127.0.0.1', `ORIGIN=${origin}`, `RP_ID=${rpId}`, `SESSION_SECRET=${secret}`, `DATABASE_PATH=${join(home(), 'relay.sqlite')}`, `WEB_DIST=${webDist()}`, ''].join('\n'), { mode: 0o600 });
  try { chmodSync(envFile, 0o600); } catch { /* windows */ }
  if (!existsSync(serverEntry())) throw new Error(`relay not built: ${serverEntry()} is missing (run npm run build)`);

  if (hasServiceManager()) {
    const r = installService(relaySpec(envFile));
    msgs.push(r.ok ? `Relay service installed (${r.note}).` : `Relay service problem: ${r.note}`);
  } else {
    // no EnvironmentFile support elsewhere: start it directly with the same env
    const env = Object.fromEntries(readFileSync(envFile, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    spawn(process.execPath, [serverEntry()], { detached: true, stdio: 'ignore', env: { ...process.env, ...env } }).unref();
    msgs.push('Relay started in the background (no service manager found, so it will not autostart).');
  }
  if (!(await waitHttp(`http://127.0.0.1:${opts.port}/healthz`))) throw new Error(`the relay did not come up on 127.0.0.1:${opts.port}`);

  if (!opts.origin) {
    const s = tailscaleServe(opts.port);
    msgs.push(s.ok ? `Published with Tailscale Serve: ${origin}` : `Tailscale Serve failed: ${s.note}\n  Run it yourself: tailscale serve --bg ${opts.port}\n  (permission problem? ${FIX.operator})`);
  } else msgs.push(`Using your own HTTPS front: ${origin} -> 127.0.0.1:${opts.port}`);

  const cfg = loadConfig();
  cfg.relayUrl = `http://127.0.0.1:${opts.port}`; cfg.publicUrl = origin; cfg.localRelay = { port: opts.port, origin };
  saveConfig(cfg);
  return msgs;
}

export async function stopAll(): Promise<string[]> {
  const out: string[] = [];
  if (controlService('ccpocket', 'stop').ok) out.push('Agent service stopped.');
  else if (await serviceUp()) { await localCall('POST', '/stop', {}).catch(() => undefined); out.push('Agent stopped.'); }
  else out.push('Agent was not running.');
  const cfg = loadConfig();
  if (cfg.localRelay && controlService('ccpocket-relay', 'stop').ok) out.push('Relay service stopped.');
  return out;
}

export async function startAll(): Promise<string[]> {
  const out: string[] = [];
  const cfg = loadConfig();
  if (cfg.localRelay && serviceInstalled('ccpocket-relay')) { controlService('ccpocket-relay', 'start'); out.push('Relay service started.'); }
  await startAgent(); out.push('Agent running.');
  return out;
}

export function tailLogs(lines: number, follow: boolean): void {
  const file = join(logDir(), 'agent.log');
  if (!existsSync(file)) { console.log(`No log yet (${file}).`); return; }
  const text = readFileSync(file, 'utf8').split('\n').slice(-lines - 1).join('\n');
  const pretty = (l: string) => { try { const j = JSON.parse(l) as { time: number; level: number; msg: string }; return `${new Date(j.time).toLocaleTimeString()} ${j.level >= 50 ? 'ERROR' : j.level >= 40 ? 'WARN ' : 'info '} ${j.msg}`; } catch { return l; } };
  console.log(text.split('\n').filter(Boolean).map(pretty).join('\n'));
  if (follow) spawn('tail', ['-n', '0', '-F', file], { stdio: 'inherit' });
}

/** Remove service(s), hooks and the VS Code extension. Keeps ~/.ccpocket unless purge. */
export async function uninstallAll(purge: boolean): Promise<string[]> {
  const out: string[] = [];
  await stopAll();
  if (removeService('ccpocket')) out.push('Removed agent service.');
  if (removeService('ccpocket-relay')) out.push('Removed relay service.');
  out.push(`Hooks: ${uninstallHooks()}`);
  if (process.env.CCPOCKET_SKIP_EXTENSION === '1') out.push('VS Code extension step skipped.');
  else try { execFileSync('code', ['--uninstall-extension', EXT_ID], { stdio: 'ignore', timeout: 60_000 }); out.push('Removed VS Code extension.'); } catch { out.push('VS Code extension: not removed (code command unavailable or not installed).'); }
  const cfg = loadConfig();
  if (cfg.localRelay) out.push(`Tailscale Serve still publishes the relay. Stop it with: tailscale serve --bg ${cfg.localRelay.port} off   (or: tailscale serve reset)`);
  if (purge) { rmSync(home(), { recursive: true, force: true }); out.push(`Deleted ${home()}.`); }
  else out.push(`Kept ${home()} (keys, paired phones). Delete it with: ccpocket uninstall --purge`);
  return out;
}
