import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
export const cli = join(root, 'packages/agent/dist/cli.js');

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });

export interface Stack {
  origin: string; tmp: string; env: NodeJS.ProcessEnv; project: string; remote: string; dbPath: string;
  server: ChildProcess; pair: ChildProcess; pairUrl: string;
  approve(): Promise<string>; // returns the code the terminal showed
  run(args: string[]): string;
  stop(): Promise<void>;
}

/** Real relay process + real agent service + fake claude, all in a throwaway home. */
export async function startStack(): Promise<Stack> {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-e2e-')));
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const dbPath = join(tmp, 'relay.sqlite');
  const env: NodeJS.ProcessEnv = {
    ...process.env, CCPOCKET_HOME: join(tmp, 'home'), CLAUDE_CONFIG_DIR: join(tmp, 'claude'),
    CCPOCKET_CLAUDE_SETTINGS: join(tmp, 'claude', 'settings.json'), CCPOCKET_CLAUDE_BIN: join(root, 'tools/fake-claude.js'), FAKE_CLAUDE_WORK_MS: '400',
    // tests must never touch the real systemd / VS Code of the machine they run on
    CCPOCKET_NO_SERVICE_MANAGER: '1', CCPOCKET_SKIP_EXTENSION: '1', CCPOCKET_SYSTEMD_DIR: join(tmp, 'units'),
  };
  const server = spawn(process.execPath, [join(root, 'packages/server/dist/main.js')], {
    env: { ...env, PORT: String(port), HOST: '127.0.0.1', ORIGIN: origin, RP_ID: 'localhost', DATABASE_PATH: dbPath, WEB_DIST: join(root, 'packages/web/dist'), RATE_LIMIT_SCALE: '100', LOG_LEVEL: 'warn' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${origin}/healthz`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }

  const project = join(tmp, 'my-app'); const remote = join(tmp, 'remote.git');
  mkdirSync(project, { recursive: true });
  const sh = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, stdio: 'ignore' });
  sh('git', ['init', '-q', '--bare', remote], tmp);
  sh('git', ['init', '-q', '-b', 'main'], project);
  sh('git', ['config', 'user.email', 't@t'], project); sh('git', ['config', 'user.name', 't'], project);
  sh('git', ['remote', 'add', 'origin', remote], project);

  const run = (args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
  run(['hooks', 'install', '--yes']);
  run(['projects', 'add', project]);

  const pair = spawn(process.execPath, [cli, 'init', '--relay', origin], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = ''; pair.stdout!.on('data', (d) => { out += d; }); pair.stderr!.on('data', (d) => { out += d; });
  let pairUrl = '';
  for (let i = 0; i < 100 && !pairUrl; i++) { await new Promise((r) => setTimeout(r, 100)); pairUrl = /(http:\/\/localhost:\d+\/pair#\S+)/.exec(out)?.[1] ?? ''; }
  if (!pairUrl) throw new Error('no pairing URL printed:\n' + out);

  const approve = async () => {
    for (let i = 0; i < 100; i++) { const m = /Approve phone ".*"\? Code (\d{4}) \[y\/N\]/.exec(out); if (m) { pair.stdin!.write('y\n'); return m[1]!; } await new Promise((r) => setTimeout(r, 100)); }
    throw new Error('terminal never asked for approval:\n' + out);
  };
  const stop = async () => {
    try { const l = JSON.parse(readFileSync(join(env.CCPOCKET_HOME!, 'local.json'), 'utf8')) as { pid: number }; process.kill(l.pid); } catch { /* not running */ }
    pair.kill(); server.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(tmp, { recursive: true, force: true });
  };
  return { origin, tmp, env, project, remote, dbPath, server, pair, pairUrl, approve, run, stop };
}
