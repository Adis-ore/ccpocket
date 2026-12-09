import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

export interface ServiceSpec {
  name: string;               // "ccpocket" | "ccpocket-relay"
  description: string;
  exec: string[];             // [node, script, ...args]
  env?: Record<string, string>;
  envFile?: string;           // KEY=VALUE file (mode 600) for secrets, Linux only
  after?: string[];           // other service names to start after
}

export type Platform = 'linux' | 'win32' | 'darwin';
const q = (s: string) => (/[\s"'\\$]/.test(s) ? `"${s.replace(/(["\\$`])/g, '\\$1')}"` : s);

// ---------- pure generators (unit-tested) ----------
export function systemdUnit(s: ServiceSpec): string {
  const lines = [
    '[Unit]', `Description=${s.description}`, 'After=network-online.target' + (s.after ?? []).map((a) => ` ${a}.service`).join(''),
    ...(s.after ?? []).map((a) => `Wants=${a}.service`), '',
    '[Service]', `ExecStart=${s.exec.map(q).join(' ')}`, 'Restart=on-failure', 'RestartSec=5',
    ...Object.entries(s.env ?? {}).map(([k, v]) => `Environment=${q(`${k}=${v}`)}`),
    ...(s.envFile ? [`EnvironmentFile=${s.envFile}`] : []), '',
    '[Install]', 'WantedBy=default.target', '',
  ];
  return lines.join('\n');
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function windowsTaskXml(s: ServiceSpec): string {
  const [cmd, ...args] = s.exec;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${xml(s.description)}</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit><StartWhenAvailable>true</StartWhenAvailable>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(cmd ?? '')}</Command><Arguments>${xml(args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '))}</Arguments></Exec></Actions>
</Task>
`;
}

export function launchdPlist(s: ServiceSpec, logPath: string): string {
  const env = Object.entries(s.env ?? {});
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.${xml(s.name)}</string>
  <key>ProgramArguments</key><array>${s.exec.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  ${env.length ? `<key>EnvironmentVariables</key><dict>${env.map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join('')}</dict>` : ''}
  <key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(logPath)}</string><key>StandardErrorPath</key><string>${xml(logPath)}</string>
</dict></plist>
`;
}

// ---------- doing it ----------
const noManager = () => process.env.CCPOCKET_NO_SERVICE_MANAGER === '1';
const systemdDir = () => process.env.CCPOCKET_SYSTEMD_DIR ?? join(homedir(), '.config', 'systemd', 'user');
const launchDir = () => process.env.CCPOCKET_LAUNCHD_DIR ?? join(homedir(), 'Library', 'LaunchAgents');
const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' });

export function hasServiceManager(platform: Platform = process.platform as Platform): boolean {
  if (noManager()) return false;
  const probe = platform === 'linux' ? run('systemctl', ['--user', '--version']) : platform === 'win32' ? run('schtasks', ['/?']) : run('launchctl', ['version']);
  return probe.status === 0;
}

export function installService(s: ServiceSpec, platform: Platform = process.platform as Platform): { ok: boolean; note: string } {
  if (platform === 'linux') {
    mkdirSync(systemdDir(), { recursive: true });
    writeFileSync(join(systemdDir(), `${s.name}.service`), systemdUnit(s));
    if (noManager()) return { ok: true, note: 'unit written (service manager skipped)' };
    const steps = [['daemon-reload'], ['enable', '--now', `${s.name}.service`]];
    for (const a of steps) { const r = run('systemctl', ['--user', ...a]); if (r.status !== 0) return { ok: false, note: `systemctl --user ${a.join(' ')} failed: ${r.stderr.trim()}` }; }
    // keep the service running after logout / before login (needs no root on most distros)
    const l = run('loginctl', ['enable-linger', userInfo().username]);
    return { ok: true, note: l.status === 0 ? 'enabled with linger' : 'enabled (could not enable linger: it will start at login instead)' };
  }
  if (platform === 'win32') {
    const file = join(process.env.TEMP ?? homedir(), `${s.name}-task.xml`);
    writeFileSync(file, '\ufeff' + windowsTaskXml(s), 'utf16le');
    if (noManager()) return { ok: true, note: 'task xml written (service manager skipped)' };
    const r = run('schtasks', ['/Create', '/TN', s.name, '/XML', file, '/F']);
    if (r.status !== 0) return { ok: false, note: r.stderr.trim() || r.stdout.trim() };
    run('schtasks', ['/Run', '/TN', s.name]);
    rmSync(file, { force: true });
    return { ok: true, note: 'scheduled task created (runs at logon)' };
  }
  mkdirSync(launchDir(), { recursive: true });
  const plist = join(launchDir(), `dev.${s.name}.plist`);
  writeFileSync(plist, launchdPlist(s, join(homedir(), '.ccpocket', 'logs', `${s.name}.log`)));
  if (noManager()) return { ok: true, note: 'plist written (service manager skipped)' };
  run('launchctl', ['unload', plist]);
  const r = run('launchctl', ['load', '-w', plist]);
  return { ok: r.status === 0, note: r.status === 0 ? 'LaunchAgent loaded' : r.stderr.trim() };
}

export function serviceInstalled(name: string, platform: Platform = process.platform as Platform): boolean {
  if (platform === 'linux') return existsSync(join(systemdDir(), `${name}.service`));
  if (platform === 'darwin') return existsSync(join(launchDir(), `dev.${name}.plist`));
  return !noManager() && run('schtasks', ['/Query', '/TN', name]).status === 0;
}

export function controlService(name: string, action: 'start' | 'stop' | 'restart', platform: Platform = process.platform as Platform): { ok: boolean; note: string } {
  if (noManager() || !serviceInstalled(name, platform)) return { ok: false, note: 'service not installed' };
  let r;
  if (platform === 'linux') r = run('systemctl', ['--user', action, `${name}.service`]);
  else if (platform === 'win32') {
    if (action === 'restart') { run('schtasks', ['/End', '/TN', name]); r = run('schtasks', ['/Run', '/TN', name]); }
    else r = run('schtasks', [action === 'start' ? '/Run' : '/End', '/TN', name]);
  } else {
    const label = `dev.${name}`;
    r = action === 'stop' ? run('launchctl', ['stop', label]) : action === 'start' ? run('launchctl', ['start', label]) : (run('launchctl', ['stop', label]), run('launchctl', ['start', label]));
  }
  return { ok: r.status === 0, note: r.stderr.trim() };
}

export function removeService(name: string, platform: Platform = process.platform as Platform): boolean {
  if (!serviceInstalled(name, platform) && !(platform === 'linux' && existsSync(join(systemdDir(), `${name}.service`)))) return false;
  if (platform === 'linux') {
    if (!noManager()) { run('systemctl', ['--user', 'disable', '--now', `${name}.service`]); }
    rmSync(join(systemdDir(), `${name}.service`), { force: true });
    if (!noManager()) run('systemctl', ['--user', 'daemon-reload']);
  } else if (platform === 'win32') { if (!noManager()) { run('schtasks', ['/End', '/TN', name]); run('schtasks', ['/Delete', '/TN', name, '/F']); } }
  else { const f = join(launchDir(), `dev.${name}.plist`); if (!noManager()) run('launchctl', ['unload', f]); rmSync(f, { force: true }); }
  return true;
}

export const which = (bin: string): string | null => {
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')[0]?.trim() || null; } catch { return null; }
};
