import { detectRuntime } from './sandbox.js';
import { startGuestServer, type FromListener } from './guest-server.js';

/** `ccpocket guest-listener`: started by the agent (never by hand) as its own process; talks to the agent over IPC only. */
export async function runGuestListener(argv: string[]): Promise<void> {
  if (!process.send) { console.error('internal command: started by the ccpocket service'); process.exit(2); }
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const port = Number(arg('port') ?? 0);
  const origin = arg('origin');
  const ui = arg('ui');
  if (!origin || !ui || !Number.isInteger(port)) { console.error('missing --origin, --ui or --port'); process.exit(2); }
  const send = (m: FromListener) => { if (process.connected) process.send!(m); };
  const srv = await startGuestServer({ port, publicOrigin: origin, uiDir: ui, runtime: detectRuntime(), send });
  let closing = false;
  const quit = () => { if (closing) return; closing = true; void srv.close().finally(() => process.exit(0)); };
  process.on('message', (m: { t?: string }) => { if (m?.t === 'stop') quit(); else srv.handle(m); });
  process.on('disconnect', quit); // the agent went away: end every share (stops guest containers) and exit
  process.on('SIGTERM', quit);
  send({ t: 'ready', port: srv.port });
}
