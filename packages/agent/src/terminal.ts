import { EventEmitter } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pty from '@homebridge/node-pty-prebuilt-multiarch';
import { RingBuffer } from './ring.js';
import { claudeProjectsDir, encodeProjectDir } from './paths.js';

/** True when Claude already has a saved session for this folder, so we should resume it. */
export function hasEarlierSession(projectPath: string): boolean {
  try {
    const dir = join(claudeProjectsDir(), encodeProjectDir(projectPath));
    return existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.jsonl'));
  } catch { return false; }
}

export function claudeCommand(projectPath: string, firstPrompt?: string): { file: string; args: string[] } {
  const bin = process.env.CCPOCKET_CLAUDE_BIN ?? 'claude';
  const args = [...(hasEarlierSession(projectPath) ? ['--continue'] : []), ...(firstPrompt ? [firstPrompt] : [])];
  if (/\.(c|m)?js$/.test(bin)) return { file: process.execPath, args: [bin, ...args] };
  if (process.platform === 'win32') return { file: 'cmd.exe', args: ['/c', bin, ...args] };
  return { file: bin, args };
}

export class Terminal extends EventEmitter<{ data: [string]; exit: [number | null] }> {
  readonly ring = new RingBuffer(200 * 1024);
  readonly subscribers = new Set<string>();
  lastOutput = 0;
  lastInput = 0;
  exited = false;
  /** ccpocket ended it (stop, panic, restart): not a crash. */
  killedByUs = false;
  exitSignal: number | null = null;
  private proc: pty.IPty;

  constructor(readonly projectPath: string, cols = 80, rows = 24, firstPrompt?: string) {
    super();
    const { file, args } = claudeCommand(projectPath, firstPrompt);
    this.proc = pty.spawn(file, args, {
      name: 'xterm-256color', cols, rows, cwd: projectPath,
      env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>,
    });
    this.proc.onData((d) => { this.lastOutput = Date.now(); this.ring.push(d); this.emit('data', d); });
    this.proc.onExit(({ exitCode, signal }) => { this.exited = true; this.exitSignal = signal || null; this.emit('exit', exitCode ?? null); });
  }
  write(data: string) { if (!this.exited) { this.lastInput = Date.now(); this.proc.write(data); } }
  resize(cols: number, rows: number) { if (!this.exited) { try { this.proc.resize(cols, rows); } catch { /* already gone */ } } }
  kill() { if (!this.exited) { this.killedByUs = true; try { this.proc.kill(); } catch { /* */ } } }
}
