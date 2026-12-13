// Assemble the publishable npm package (name and command from ccpocket.config.json) in ./dist-npm from the built workspaces.
// Layout mirrors the monorepo so the agent finds the relay, web app and VS Code extension by relative path:
//   agent/dist/cli.js   server/dist/main.js   web/dist/   web/dist-guest/   agent/assets/ccpocket.vsix
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist-npm');
const j = (p) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));
const need = ['packages/agent/dist/cli.js', 'packages/server/dist/main.js', 'packages/web/dist/index.html', 'packages/web/dist-guest/guest.html', 'packages/agent/assets/ccpocket.vsix'];
for (const f of need) if (!existsSync(resolve(root, f))) { console.error(`Missing ${f}. Run "npm run build" first.`); process.exit(1); }

rmSync(out, { recursive: true, force: true });
for (const [from, to] of [['packages/agent/dist', 'agent/dist'], ['packages/agent/assets', 'agent/assets'], ['packages/server/dist', 'server/dist'], ['packages/web/dist', 'web/dist'], ['packages/web/dist-guest', 'web/dist-guest']]) {
  mkdirSync(resolve(out, dirname(to)), { recursive: true });
  cpSync(resolve(root, from), resolve(out, to), { recursive: true });
}
chmodSync(resolve(out, 'agent/dist/cli.js'), 0o755);
for (const f of ['LICENSE', 'README.md']) cpSync(resolve(root, f), resolve(out, f));

const rootPkg = j('package.json');
const brand = j('ccpocket.config.json');
const version = (process.env.CCPOCKET_VERSION ?? '0.1.0').replace(/^v/, '');
if (!/^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(version)) { console.error(`Not a version: ${version}`); process.exit(1); }
const dependencies = { ...j('packages/agent/package.json').dependencies, ...j('packages/server/package.json').dependencies };
delete dependencies['@ccpocket/shared']; // bundled into the dist files
const pkg = {
  name: brand.npmPackage, version, description: rootPkg.description, license: 'MIT', type: 'module',
  bin: { [brand.command]: 'agent/dist/cli.js' },
  files: ['agent', 'server', 'web', 'LICENSE', 'README.md'],
  engines: { node: '>=22' },
  repository: rootPkg.repository, homepage: rootPkg.homepage, bugs: rootPkg.bugs,
  keywords: ['claude-code', 'claude', 'vscode', 'remote', 'pwa', 'tailscale'],
  dependencies,
};
writeFileSync(resolve(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
// the agent reads its own version from ../package.json next to dist/
writeFileSync(resolve(out, 'agent/package.json'), JSON.stringify({ name: 'ccpocket-agent', version, type: 'module' }) + '\n');
console.log(`Packed ${brand.npmPackage}@${version} into ${out}`);
