import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from './brand.js';
import type { Run } from './update.js';

/**
 * `npx <package> init` runs from npm's temporary cache (~/.npm/_npx/…), which npm may clear at any time. The service
 * and the Claude hooks that init installs point at the running file, so they must not point into that cache. init
 * therefore first installs the package globally and hands over to that copy.
 */
export const isNpxCache = (cli: string): boolean => /[\\/]_npx[\\/]/.test(cli);

const defaultRun: Run = (cmd, args, cwd) => {
  // npm is npm.cmd on Windows, which needs a shell
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 600_000, shell: process.platform === 'win32' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? r.error?.message ?? '' };
};

/** Install this exact version globally; returns the path of the installed cli, or why it failed. */
export function installGlobally(version: string, run: Run = defaultRun, pkg = BRAND.npmPackage): { ok: true; cli: string } | { ok: false; note: string } {
  if (!/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version)) return { ok: false, note: `unknown version "${version}"` };
  const i = run('npm', ['install', '-g', '--no-fund', '--no-audit', `${pkg}@${version}`]);
  if (i.status !== 0) {
    const why = (i.stderr || i.stdout).trim().split('\n').slice(-3).join(' | ');
    return { ok: false, note: /EACCES|permission denied/i.test(why)
      ? `npm may not write to its global folder (${why}). Do not use sudo: point npm at a folder you own (npm config set prefix ~/.npm-global, then add ~/.npm-global/bin to PATH), then run: npm install -g ${pkg} && ${BRAND.command} init`
      : `npm install -g ${pkg}@${version} failed: ${why}` };
  }
  const root = run('npm', ['root', '-g']).stdout.trim();
  const cli = join(root, pkg, 'agent', 'dist', 'cli.js');
  return root && existsSync(cli) ? { ok: true, cli } : { ok: false, note: `installed, but could not find it under ${root || 'the global npm folder'}` };
}
