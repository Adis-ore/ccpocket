import { execFileSync } from 'node:child_process';
import { planInstall } from './hooks.js';
import { localCall } from './local-client.js';
import { claudeSettingsPath } from './paths.js';
import { serviceInstalled } from './svc.js';
import { loadConfig, loadDevice } from './store.js';
import { FIX, tailscaleInfo, tailscaleServeStatus } from './tailscale.js';

export interface Check { name: string; level: 'ok' | 'warn' | 'fail'; detail: string; fix?: string }
const ver = (cmd: string, args = ['--version']) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')[0]!.trim(); } catch { return null; } };

export async function runDoctor(): Promise<Check[]> {
  const out: Check[] = [];
  const add = (c: Check) => out.push(c);
  let cfg: ReturnType<typeof loadConfig>; let dev: ReturnType<typeof loadDevice>;
  try { cfg = loadConfig(); dev = loadDevice(); } catch (e) {
    add({ name: 'ccpocket files', level: 'fail', detail: (e as Error).message, fix: 'Fix the file named above, or move it away and run: ccpocket init' });
    return out;
  }

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add(nodeMajor >= 22 ? { name: 'Node.js', level: 'ok', detail: `v${process.versions.node}` } : { name: 'Node.js', level: 'fail', detail: `v${process.versions.node} (need 22+)`, fix: 'Install Node 22 or newer: https://nodejs.org (Arch: sudo pacman -S nodejs npm)' });
  const git = ver('git');
  add(git ? { name: 'git', level: 'ok', detail: git } : { name: 'git', level: 'fail', detail: 'not found', fix: 'Install git (Arch: sudo pacman -S git)' });
  const claudeBin = process.env.CCPOCKET_CLAUDE_BIN ?? 'claude';
  const claude = ver(claudeBin);
  add(claude ? { name: 'claude (Claude Code)', level: 'ok', detail: claude } : { name: 'claude (Claude Code)', level: 'fail', detail: 'not found on PATH', fix: 'Install Claude Code and log in once in a terminal: https://code.claude.com/docs/en/quickstart' });
  const code = ver('code');
  add(code ? { name: 'code (VS Code CLI)', level: 'ok', detail: code } : { name: 'code (VS Code CLI)', level: 'warn', detail: 'not found', fix: 'In VS Code run “Shell Command: Install ‘code’ command in PATH” (Windows: tick it in the installer). The VS Code companion extension needs it.' });

  // hooks
  try { const p = planInstall(); add(p.changed ? { name: 'Claude Code hooks', level: 'warn', detail: `missing or out of date in ${claudeSettingsPath()}`, fix: 'Run: ccpocket hooks install' } : { name: 'Claude Code hooks', level: 'ok', detail: 'installed' }); }
  catch (e) { add({ name: 'Claude Code hooks', level: 'fail', detail: (e as Error).message, fix: `Fix the JSON in ${claudeSettingsPath()}` }); }

  // service + relay
  add(dev ? { name: 'Set up', level: 'ok', detail: `agent ${dev.agentId}` } : { name: 'Set up', level: 'fail', detail: 'no device registered', fix: 'Run: ccpocket init' });
  const running = await localCall('GET', '/status').then(() => true).catch(() => false);
  add(running ? { name: 'Agent service', level: 'ok', detail: 'running' } : { name: 'Agent service', level: dev ? 'fail' : 'warn', detail: serviceInstalled('ccpocket') ? 'installed but not running' : 'not installed', fix: 'Run: ccpocket start   (or ccpocket init)' });
  try {
    const r = await fetch(cfg.relayUrl.replace(/\/$/, '') + '/healthz', { signal: AbortSignal.timeout(5000) });
    add(r.ok ? { name: 'Relay reachable', level: 'ok', detail: cfg.relayUrl } : { name: 'Relay reachable', level: 'fail', detail: `${cfg.relayUrl} answered ${r.status}`, fix: 'Check the relay is running (ccpocket-relay service / journalctl --user -u ccpocket-relay)' });
  } catch { add({ name: 'Relay reachable', level: 'fail', detail: `cannot reach ${cfg.relayUrl}`, fix: cfg.localRelay ? 'Start the relay: ccpocket start' : 'Check the URL and your internet connection' }); }

  // Tailscale (default free path)
  if (cfg.localRelay || process.env.CCPOCKET_DOCTOR_TAILSCALE === '1') {
    const ts = tailscaleInfo();
    if (!ts.installed) add({ name: 'Tailscale installed', level: 'fail', detail: 'not found', fix: FIX.install });
    else {
      add({ name: 'Tailscale installed', level: 'ok', detail: 'yes' });
      add(ts.running ? { name: 'Tailscale logged in', level: 'ok', detail: ts.dnsName ?? 'running' } : { name: 'Tailscale logged in', level: 'fail', detail: ts.backendState ?? ts.error ?? 'not running', fix: FIX.login });
      if (ts.running) add(ts.httpsEnabled ? { name: 'Tailnet HTTPS certificates', level: 'ok', detail: 'enabled' } : { name: 'Tailnet HTTPS certificates', level: 'fail', detail: 'not enabled for this tailnet', fix: FIX.https });
      if (ts.running && cfg.localRelay) {
        const st = tailscaleServeStatus();
        add(st.includes(String(cfg.localRelay.port)) ? { name: 'Tailscale Serve', level: 'ok', detail: `publishing 127.0.0.1:${cfg.localRelay.port}` } : { name: 'Tailscale Serve', level: 'fail', detail: 'relay is not published', fix: `Run: tailscale serve --bg ${cfg.localRelay.port}   (if it asks for permission: ${FIX.operator})` });
      }
    }
  }

  // clock
  const skew = await clockSkew(cfg.relayUrl);
  if (skew !== null) add(Math.abs(skew) <= MAX_CLOCK_SKEW_MS ? { name: 'Clock', level: 'ok', detail: `within ${Math.max(1, Math.round(Math.abs(skew) / 1000))} s of the relay` } : { name: 'Clock', level: 'fail', detail: `${Math.round(skew / 60_000)} minutes off the relay's clock; sharing is refused until it is fixed`, fix: 'Turn on network time (Linux: timedatectl set-ntp true)' });

  // sleep
  if (process.platform === 'linux') {
    const masked = (() => { try { return execFileSync('systemctl', ['is-enabled', 'sleep.target'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return String((e as { stdout?: string }).stdout ?? '').trim(); } })();
    add(masked === 'masked' ? { name: 'PC sleep', level: 'ok', detail: 'suspend is disabled' } : { name: 'PC sleep', level: 'warn', detail: 'the PC may suspend and then your phone cannot reach it', fix: 'To stop suspend (needs admin once): sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target — and set lid-close to “ignore” in /etc/systemd/logind.conf (HandleLidSwitch=ignore). Undo with unmask.' });
  } else if (process.platform === 'win32') add({ name: 'PC sleep', level: 'warn', detail: 'check power settings', fix: 'Settings → System → Power → set “Sleep” to Never when plugged in; lid close action: Do nothing.' });
  else add({ name: 'PC sleep', level: 'warn', detail: 'check power settings', fix: 'Run: sudo pmset -c sleep 0   (or System Settings → Battery → prevent automatic sleeping)' });
  return out;
}

/** Most a clock may be off before ccpocket refuses to share (invites and time limits depend on it). */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;
/**
 * How far this PC's clock is from the relay's (its Date header), or null when it cannot be measured or the relay runs
 * on this PC (then both use the same clock and cannot disagree).
 */
export async function clockSkew(relayUrl: string, fetchImpl: typeof fetch = fetch): Promise<number | null> {
  let host = '';
  try { host = new URL(relayUrl).hostname; } catch { return null; }
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) return null;
  try {
    const t0 = Date.now();
    const res = await fetchImpl(relayUrl.replace(/\/$/, '') + '/healthz', { signal: AbortSignal.timeout(10_000) });
    const date = Date.parse(res.headers.get('date') ?? '');
    if (Number.isNaN(date)) return null;
    return Math.round((t0 + Date.now()) / 2) - date;
  } catch { return null; }
}

export function printChecks(cs: Check[]): boolean {
  const icon = { ok: '✓', warn: '!', fail: '✗' } as const;
  for (const c of cs) { console.log(`${icon[c.level]} ${c.name}: ${c.detail}`); if (c.fix && c.level !== 'ok') console.log(`    → ${c.fix}`); }
  return cs.every((c) => c.level !== 'fail');
}
