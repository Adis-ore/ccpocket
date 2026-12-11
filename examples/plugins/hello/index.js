import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function run(action, values, ctx) {
  const folder = join(ctx.homeDir, 'ccpocket-scratch', `task-${Date.now()}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'TASK.md'), values.task + '\n');
  const projectId = ctx.startSession(folder, 'Read TASK.md and do what it says.');
  return { text: 'Started', projectId }; // the phone opens that project's terminal
}
