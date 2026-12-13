import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pino } from 'pino';
import { randomToken } from '@ccpocket/shared';
import { Agent } from './agent.js';
import { startLocalServer } from './local-server.js';
import { loadConfig, loadDevice, loadLocal, saveLocal } from './store.js';
import { appendAudit } from './audit.js';
import { localPath, logDir } from './paths.js';
import { localCall } from './local-client.js';

export function makeLogger(toFile = true) {
  if (!toFile) return pino({ level: process.env.CCPOCKET_LOG ?? 'info' });
  mkdirSync(logDir(), { recursive: true, mode: 0o700 });
  const file = join(logDir(), 'agent.log');
  try { if (existsSync(file) && statSync(file).size > 5 * 1024 * 1024) { renameSync(file, file + '.1'); } } catch { /* rotate best-effort */ }
  return pino({ level: process.env.CCPOCKET_LOG ?? 'info' }, pino.destination({ dest: file, sync: false, mkdir: true }));
}

/** Replace every secret value (16+ characters) in a log line. */
export function redactSecrets(text: string, secrets: string[]): string {
  let t = text;
  for (const s of secrets) if (s && s.length >= 16) t = t.split(s).join('[secret]');
  return t;
}

/** Run the background agent in this process (what the system service executes). */
export async function runService(opts: { toFile?: boolean } = {}): Promise<{ agent: Agent; stop: () => Promise<void> }> {
  const device = loadDevice();
  if (!device) throw new Error('not set up: run `ccpocket init` first');
  if (await localCall('GET', '/status').then(() => true).catch(() => false)) throw new Error('ccpocket is already running');
  const config = loadConfig();
  // local.json is removed on a clean stop: still there means the last run ended by a crash, a forced kill or a power cut
  const leftOver = loadLocal();
  const logger = makeLogger(opts.toFile ?? true);
  const token = randomToken(32);
  // secrets never reach the log file, even if an error message happens to carry one (read live: rotate updates `device` in place)
  const line = (a: unknown[]) => redactSecrets(a.map(String).join(' '), [device.token, device.secretKey, token]);
  const log = {
    info: (...a: unknown[]) => logger.info(line(a)), warn: (...a: unknown[]) => logger.warn(line(a)),
    error: (...a: unknown[]) => logger.error(line(a)), debug: (...a: unknown[]) => logger.debug(line(a)),
  };
  const agent = new Agent(device, config, log);
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    await agent.stop(); await local.close();
    try { unlinkSync(localPath()); } catch { /* */ }
  };
  const local = await startLocalServer(agent, token, () => void stop().then(() => process.exit(0)));
  saveLocal({ port: local.port, token, pid: process.pid });
  agent.start();
  log.info(`agent ${device.agentId} up, local port ${local.port}`);
  appendAudit('agent.start', { pid: process.pid, afterUnexpectedStop: !!leftOver });
  if (leftOver) agent.alert('agent-restart', 'ccpocket started again after an unexpected stop (a crash, a forced kill or a power cut). If you did not expect this, look at: ccpocket logs and ccpocket audit');
  return { agent, stop };
}
