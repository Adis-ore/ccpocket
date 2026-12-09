import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-life-')));
process.env.CCPOCKET_HOME = join(tmp, 'home');
process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude');
process.env.CCPOCKET_CLAUDE_SETTINGS = join(tmp, 'claude', 'settings.json');
process.env.CCPOCKET_SYSTEMD_DIR = join(tmp, 'units');
process.env.CCPOCKET_SKIP_EXTENSION = '1';
process.env.CCPOCKET_CLAUDE_BIN = resolve(__dirname, '../../../tools/fake-claude.js');
const calls = join(tmp, 'calls.log');
const bin = join(tmp, 'bin'); mkdirSync(bin, { recursive: true });
const script = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
script('systemctl', `echo "systemctl $@" >> ${calls}`);
script('loginctl', `echo "loginctl $@" >> ${calls}`);
const realPath = process.env.PATH;
beforeAll(() => { process.env.PATH = `${bin}:${realPath}`; });
afterAll(() => { process.env.PATH = realPath; rmSync(tmp, { recursive: true, force: true }); });

const spec = { name: 'ccpocket', description: 'ccpocket agent', exec: ['/usr/bin/node', '/opt/my app/cli.js', 'run'], env: { PATH: '/usr/bin:/home/u/.local/bin' }, after: ['ccpocket-relay'] };

describe('service files', () => {
  it('systemd unit restarts on failure and quotes paths', async () => {
    const { systemdUnit } = await import('../src/svc');
    const u = systemdUnit({ ...spec, envFile: '/home/u/.ccpocket/relay.env' });
    expect(u).toContain('ExecStart=/usr/bin/node "/opt/my app/cli.js" run');
    expect(u).toContain('Restart=on-failure');
    expect(u).toContain('Wants=ccpocket-relay.service');
    expect(u).toContain('EnvironmentFile=/home/u/.ccpocket/relay.env');
    expect(u).toContain('WantedBy=default.target');
    expect(u).toContain('Environment=PATH=/usr/bin:/home/u/.local/bin');
  });
  it('windows task runs at logon and restarts on failure', async () => {
    const { windowsTaskXml } = await import('../src/svc');
    const x = windowsTaskXml(spec);
    expect(x).toContain('<LogonTrigger>'); expect(x).toContain('<RestartOnFailure>'); expect(x).toContain('<Command>/usr/bin/node</Command>');

  });
  it('launchd plist keeps the agent alive', async () => {
    const { launchdPlist } = await import('../src/svc');
    const p = launchdPlist(spec, '/tmp/x.log');
    expect(p).toContain('<key>KeepAlive</key>'); expect(p).toContain('dev.ccpocket'); expect(p).toContain('<key>RunAtLoad</key><true/>');
  });
});

describe('install / control / remove on linux (fake systemctl)', () => {
  it('writes the unit, enables it with linger, and removes it again', async () => {
    const s = await import('../src/svc');
    const r = s.installService(spec, 'linux');
    expect(r.ok).toBe(true);
    expect(existsSync(join(tmp, 'units', 'ccpocket.service'))).toBe(true);
    const log = readFileSync(calls, 'utf8');
    expect(log).toContain('systemctl --user daemon-reload');
    expect(log).toContain('systemctl --user enable --now ccpocket.service');
    expect(log).toContain('loginctl enable-linger');
    expect(s.controlService('ccpocket', 'restart', 'linux').ok).toBe(true);
    expect(readFileSync(calls, 'utf8')).toContain('systemctl --user restart ccpocket.service');
    expect(s.removeService('ccpocket', 'linux')).toBe(true);
    expect(existsSync(join(tmp, 'units', 'ccpocket.service'))).toBe(false);
    expect(readFileSync(calls, 'utf8')).toContain('disable --now ccpocket.service');
    expect(s.removeService('ccpocket', 'linux')).toBe(false);
  });
});

describe('tailscale', () => {
  const ok = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'adis.tail64a645.ts.net.' }, CertDomains: ['adis.tail64a645.ts.net'] });
  it('parses a healthy status (the author\'s machine)', async () => {
    const { parseStatus } = await import('../src/tailscale');
    expect(parseStatus(ok)).toMatchObject({ running: true, dnsName: 'adis.tail64a645.ts.net', httpsEnabled: true });
  });
  it('detects logged-out and HTTPS-disabled tailnets', async () => {
    const { parseStatus } = await import('../src/tailscale');
    expect(parseStatus(JSON.stringify({ BackendState: 'NeedsLogin' })).running).toBe(false);
    expect(parseStatus(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'a.b.ts.net.' }, CertDomains: null }))).toMatchObject({ running: true, httpsEnabled: false });
    expect(parseStatus('garbage').error).toBeTruthy();
  });
  it('doctor reports tailscale problems with the fix', async () => {
    script('ts-bad', `echo '{"BackendState":"Running","Self":{"DNSName":"a.b.ts.net."},"CertDomains":null}'`);
    process.env.CCPOCKET_TAILSCALE_BIN = join(bin, 'ts-bad'); process.env.CCPOCKET_DOCTOR_TAILSCALE = '1';
    const { runDoctor } = await import('../src/doctor');
    const cs = await runDoctor();
    const https = cs.find((c) => c.name === 'Tailnet HTTPS certificates')!;
    expect(https.level).toBe('fail'); expect(https.fix).toContain('HTTPS Certificates');
    script('ts-good', `if [ "$1" = status ]; then echo '${ok}'; fi`);
    process.env.CCPOCKET_TAILSCALE_BIN = join(bin, 'ts-good');
    const good = await runDoctor();
    expect(good.find((c) => c.name === 'Tailscale logged in')!.level).toBe('ok');
    expect(good.find((c) => c.name === 'Tailnet HTTPS certificates')!.level).toBe('ok');
    process.env.CCPOCKET_TAILSCALE_BIN = join(bin, 'does-not-exist');
    expect((await runDoctor()).find((c) => c.name === 'Tailscale installed')!.level).toBe('fail');
    delete process.env.CCPOCKET_DOCTOR_TAILSCALE; delete process.env.CCPOCKET_TAILSCALE_BIN;
  });
});

describe('uninstall restores the user settings exactly', () => {
  it('after init-style hook install, uninstallAll gives back the original bytes', async () => {
    const original = '{\n    "model": "opus",\n    "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "echo mine" }] }] }\n}\n';
    mkdirSync(join(tmp, 'claude'), { recursive: true });
    writeFileSync(process.env.CCPOCKET_CLAUDE_SETTINGS!, original);
    const { planInstall, applyInstall } = await import('../src/hooks');
    applyInstall(planInstall());
    expect(readFileSync(process.env.CCPOCKET_CLAUDE_SETTINGS!, 'utf8')).toContain('ccpocket-managed');
    process.env.CCPOCKET_NO_SERVICE_MANAGER = '1';
    const { uninstallAll } = await import('../src/lifecycle');
    const out = await uninstallAll(false);
    expect(out.join('\n')).toContain('restored-original');
    expect(readFileSync(process.env.CCPOCKET_CLAUDE_SETTINGS!, 'utf8')).toBe(original);
    expect(existsSync(process.env.CCPOCKET_HOME!)).toBe(true); // keys are kept without --purge
  });
});
