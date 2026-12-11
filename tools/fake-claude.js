#!/usr/bin/env node
// Fake "claude" for tests. Prints a prompt, echoes typing, pretends to work, asks a numbered
// permission question, then finishes and runs the registered Stop hook like the real Claude would.
import { exec } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

if (process.argv.includes('--version')) { console.log('0.0.0 (Fake Claude Code)'); process.exit(0); }
const workMs = Number(process.env.FAKE_CLAUDE_WORK_MS ?? 3000);
const claudeDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
const settingsPath = process.env.CCPOCKET_CLAUDE_SETTINGS ?? join(claudeDir, 'settings.json');
const cwd = process.cwd();
const resumed = process.argv.includes('--continue');

function touchSession() {
  const dir = join(claudeDir, 'projects', cwd.replace(/[/\\:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'fake-session.jsonl'), JSON.stringify({ type: 'user', cwd, t: Date.now() }) + '\n');
}

function runHooks(event, extra = {}) {
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(settingsPath, 'utf8')); } catch { /* no settings */ }
  const groups = cfg.hooks?.[event] ?? [];
  const payload = JSON.stringify({ session_id: 'fake', cwd, hook_event_name: event, ...extra });
  for (const g of groups) for (const h of g.hooks ?? []) {
    if (h.type !== 'command') continue;
    const p = exec(h.command, { cwd }, () => {});
    p.stdin.end(payload);
  }
}

let line = '';
let state = 'idle'; // idle | working | asking
const prompt = () => process.stdout.write('\r\n> ');
const extra = Number(process.env.FAKE_CLAUDE_LINES ?? 0);
process.stdout.write(`Fake Claude Code${resumed ? ' (resumed session)' : ''}\r\n`);
const first = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (first.length) process.stdout.write(`Initial prompt: ${first.join(' ')}\r\n`);
for (let i = 1; i <= extra; i++) process.stdout.write(`line ${i}\r\n`);
prompt();

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (buf) => {
  for (const ch of buf.toString('utf8')) {
    if (ch === '\x03') { if (state === 'idle' && !line) process.exit(0); line = ''; state = 'idle'; process.stdout.write('^C'); prompt(); continue; }
    if (state === 'asking') {
      if (ch === '1' || ch === '2') {
        process.stdout.write(`${ch}\r\n${ch === '1' ? 'Approved.' : 'Denied.'} Finishing...\r\n`);
        state = 'working';
        setTimeout(() => { process.stdout.write('Done.\r\n'); state = 'idle'; runHooks('Stop'); prompt(); }, 100);
      }
      continue;
    }
    if (state === 'working') continue;
    if (ch === '\r' || ch === '\n') {
      const text = line; line = '';
      process.stdout.write('\r\n');
      touchSession();
      state = 'working';
      process.stdout.write(`Working on: ${text}\r\n`);
      setTimeout(() => {
        state = 'asking';
        process.stdout.write('Do you want to proceed?\r\n 1. Yes\r\n 2. No\r\n');
        runHooks('Notification', { message: 'Claude needs your permission to proceed' });
      }, workMs);
    } else if (ch === '\x7f') { if (line) { line = line.slice(0, -1); process.stdout.write('\b \b'); } }
    else { line += ch; process.stdout.write(ch); }
  }
});
