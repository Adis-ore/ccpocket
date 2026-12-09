import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pino } from 'pino';
import { randomToken } from '@ccpocket/shared';
import { Agent } from './agent.js';
import { startLocalServer } from './local-server.js';
import { loadConfig, loadDevice, saveLocal } from './store.js';
import { localPath, logDir } from './paths.js';
import { localCall } from './local-client.js';

export function makeLogger(toFile = true) {
  if (!toFile) return pino({ level: process.env.CCPOCKET_LOG ?? 'info' });
  mkdirSync(logDir(), { recursive: true, mode: 0o700 });
  const file = join(logDir(), 'agent.log');
  try { if (existsSync(file) && statSync(file).size > 5 * 1024 * 1024) { renameSync(file, file + '.1'); } } catch { /* rotate best-effort */ }
  return pino({ level: process.env.CCPOCKET_LOG ?? 'info' }, pino.destination({ dest: file, sync: false, mkdir: true }));
}

/** Run the background agent in this process (what the system service executes). */
export async function runService(opts: { toFile?: boolean } = {}): Promise<{ agent: Agent; stop: () => Promise<void> }> {
  const device = loadDevice();
  if (!device) throw new Error('not set up: run `ccpocket init` first');
  if (await localCall('GET', '/status').then(() => true).catch(() => false)) throw new Error('ccpocket is already running');
  const config = loadConfig();
  const logger = makeLogger(opts.toFile ?? true);
  const log = {
    info: (...a: unknown[]) => logger.info(a.map(String).join(' ')), warn: (...a: unknown[]) => logger.warn(a.map(String).join(' ')),
    error: (...a: unknown[]) => logger.error(a.map(String).join(' ')), debug: (...a: unknown[]) => logger.debug(a.map(String).join(' ')),
  };
  const agent = new Agent(device, config, log);
  const token = randomToken(32);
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
  return { agent, stop };
}
