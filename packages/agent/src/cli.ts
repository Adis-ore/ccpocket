import { Command } from 'commander';
import { createInterface } from 'node:readline/promises';
import qr from 'qrcode-terminal';
import { BRAND, DEFAULT_RELAY } from './brand.js';
import { localCall } from './local-client.js';
import { runService } from './service.js';
import { ensureDevice, rotateDevice } from './setup.js';
import { loadConfig, loadDevice, loadLocal, saveConfig, saveDevice } from './store.js';
import { relayHttp } from './relay-client.js';
import { hookCommand } from './hook-cmd.js';
import { applyInstall, planInstall, uninstallHooks } from './hooks.js';
import { runDoctor, printChecks } from './doctor.js';
import { installAgentService, installExtension, setupLocalRelay, startAgent, startAll, stopAll, tailLogs, uninstallAll } from './lifecycle.js';
import { controlService } from './svc.js';
import { loadPlugins, pluginsDir } from './plugins.js';
import { applyUpdate, checkUpdate, currentVersion, detectInstall } from './update.js';
import { installGlobally, isNpxCache } from './npx.js';
import { spawnSync } from 'node:child_process';
import { shareApply, shareCommand, shareDiscard, shareEnd, shareList, shareReview, shareRole, watchShare } from './share-cli.js';
import { runGuestListener } from './guest-main.js';
import { appendAudit, verifyAudit } from './audit.js';
import { auditPath } from './paths.js';
import { sanitizeForTerminal as safeText } from './share-patch.js';

async function askYes(q: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { const a = (await rl.question(q)).trim().toLowerCase(); return a === 'y' || a === 'yes'; } catch { return false; } finally { rl.close(); }
}

async function installHooksInteractive(yes: boolean): Promise<void> {
  const plan = planInstall();
  if (!plan.changed) { console.log('Claude Code hooks already installed.'); return; }
  console.log(`\nccpocket will change ${plan.path}:\n\n${plan.diff}\n`);
  if (!yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question('Write this change (a timestamped backup is kept)? [y/N] ')).trim().toLowerCase();
    rl.close();
    if (a !== 'y' && a !== 'yes') { console.log('Skipped. Notifications from Claude will not work until hooks are installed.'); return; }
  }
  const r = applyInstall(plan);
  console.log(r.backupPath ? `Done. Backup: ${r.backupPath}` : 'Done.');
}

const program = new Command(BRAND.command).description('Control your Claude Code projects from your phone').version('0.1.0');

const ensureRunning = startAgent;

async function pairFlow() {
  const p = await localCall<{ code: string; url: string; expiresAt: number }>('POST', '/pair/start', {});
  console.log('\nScan this QR code with your phone camera (valid 5 minutes):\n');
  qr.generate(p.url, { small: true });
  console.log(`\n${p.url}\nPairing code: ${p.code}\n\nWaiting for your phone...`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const deadline = Date.now() + 5 * 60_000 + 60_000;
  try {
    while (Date.now() < deadline) {
      const r = await localCall<{ pending: { pairingId: string; phoneName: string; code: string } | null }>('GET', '/pair/pending?wait=25', undefined, 40_000);
      if (!r.pending) continue;
      const a = (await rl.question(`Approve phone "${r.pending.phoneName}"? Code ${r.pending.code} [y/N] `)).trim().toLowerCase();
      const approve = a === 'y' || a === 'yes';
      await localCall('POST', '/pair/decide', { pairingId: r.pending.pairingId, approve });
      console.log(approve ? 'Phone paired.' : 'Denied.');
      return;
    }
    console.log('Pairing code expired. Run `ccpocket pair` again.');
  } finally { rl.close(); }
}

program.command('run').description('Run the agent in the foreground (used by the system service)').action(async () => {
  try {
    const { stop } = await runService();
    process.on('SIGINT', () => void stop().then(() => process.exit(0)));
    process.on('SIGTERM', () => void stop().then(() => process.exit(0)));
  } catch (e) { console.error((e as Error).message); process.exit(1); }
});

program.command('init').description('Set up this PC and pair a phone')
  .option('--local-relay', 'free default: run the relay on this PC and publish it with Tailscale Serve')
  .option('--origin <url>', 'with --local-relay: your own HTTPS address for the relay instead of Tailscale')
  .option('--port <n>', 'with --local-relay: relay port on 127.0.0.1', '3000')
  .option('--relay <url>', 'use an already running relay at this URL')
  .option('-y, --yes', 'do not ask before editing Claude settings')
  .option('--no-pair', 'set up without linking a phone now (for example to only share projects); link one later with `pair`')
  .action(async (o: { localRelay?: boolean; origin?: string; port: string; relay?: string; yes?: boolean; pair: boolean }) => {
    if (Number(process.versions.node.split('.')[0]) < 22) { console.error('Node 22 or newer is required.'); process.exit(1); }
    if (isNpxCache(process.argv[1] ?? '')) {
      // npx runs from a cache npm may clear: the service and hooks must point at a lasting install
      const version = currentVersion();
      console.log(`Installing ${BRAND.npmPackage}@${version} on this PC (npm install -g), so the background service keeps working after npx's temporary copy is gone…`);
      const g = installGlobally(version);
      if (!g.ok) { console.error(g.note); process.exit(1); }
      const r = spawnSync(process.execPath, [g.cli, ...process.argv.slice(2)], { stdio: 'inherit' });
      process.exit(r.status ?? 1);
    }
    const checks = (await runDoctor()).filter((c) => ['Node.js', 'git', 'claude (Claude Code)'].includes(c.name));
    if (!printChecks(checks)) { console.error('\nFix the items above, then run `ccpocket init` again.'); process.exit(1); }
    let relay = o.relay;
    if (o.localRelay || !o.relay) { // the free local relay is the default path
      for (const m of await setupLocalRelay({ port: Number(o.port), origin: o.origin })) console.log(m);
      relay = loadConfig().relayUrl;
    } else if (o.relay) { const c = loadConfig(); c.relayUrl = o.relay; c.publicUrl = undefined; saveConfig(c); }
    relay ??= loadConfig().relayUrl;
    const device = await ensureDevice(relay);
    await installHooksInteractive(!!o.yes);
    console.log(installExtension());
    console.log(installAgentService(!!loadConfig().localRelay));
    await startAgent();
    void device;
    if (o.pair) await pairFlow();
    else console.log(`\nSet up. Link a phone any time with: ${BRAND.command} pair`);
  });

program.command('pair').description('Show a QR code to link another phone').action(async () => {
  if (!loadDevice()) { console.error('Run `ccpocket init` first.'); process.exit(1); }
  await ensureRunning();
  await pairFlow();
});

program.command('status').description('Show service state, relay connection, projects and phones').action(async () => {
  if (!loadDevice()) { console.log('Not set up. Run `ccpocket init`.'); return; }
  try {
    const s = await localCall<{ name: string; relayUrl: string; relayConnected: boolean; projects: { name: string; path: string; status: string; open: boolean }[]; phones: { name: string; online: boolean; id: string }[] }>('GET', '/status');
    console.log(`Service:  running (${s.name})\nRelay:    ${s.relayUrl} — ${s.relayConnected ? 'connected' : 'NOT connected'}`);
    console.log(`Projects: ${s.projects.length}`); for (const p of s.projects) console.log(`  ${p.status.padEnd(9)} ${p.name}  ${p.path}${p.open ? '  (open in VS Code)' : ''}`);
    console.log(`Phones:   ${s.phones.length}`); for (const p of s.phones) console.log(`  ${p.online ? 'online ' : 'offline'} ${p.name}  [${p.id}]`);
  } catch { console.log('Service: NOT running. Start it with `ccpocket start`.'); process.exitCode = 1; }
});

const projects = program.command('projects').description('List detected projects; add/remove saved ones');
projects.action(async () => {
  try { const r = await localCall<{ projects: { name: string; path: string; status: string }[]; recent: { path: string }[] }>('GET', '/projects');
    for (const p of r.projects) console.log(`${p.status.padEnd(9)} ${p.path}`);
    if (r.recent.length) { console.log('\nRecent (add with `ccpocket projects add <path>`):'); for (const p of r.recent) console.log(`  ${p.path}`); }
  } catch { console.log('Service not running; saved projects:'); for (const p of loadConfig().savedProjects) console.log(`  ${p}`); }
});
projects.command('add <path>').action(async (path: string) => {
  const { resolve } = await import('node:path');
  try { const r = await localCall<{ ok: boolean; error?: string }>('POST', '/projects/add', { path: resolve(path) }); console.log(r.ok ? 'Added.' : r.error); }
  catch { const c = loadConfig(); const p = resolve(path); if (!c.savedProjects.includes(p)) c.savedProjects.push(p); saveConfig(c); console.log('Added (service not running).'); }
});
projects.command('remove <path>').action(async (path: string) => {
  const { resolve } = await import('node:path');
  try { const r = await localCall<{ ok: boolean }>('POST', '/projects/remove', { path: resolve(path) }); console.log(r.ok ? 'Removed.' : 'Not a saved project.'); }
  catch { const c = loadConfig(); c.savedProjects = c.savedProjects.filter((p) => p !== resolve(path)); saveConfig(c); console.log('Removed (service not running).'); }
});

const devices = program.command('devices').description('List paired phones');
devices.action(async () => {
  const d = loadDevice(); if (!d) { console.log('Not set up.'); return; }
  try { const r = await relayHttp<{ phones: { id: string; name: string; online: boolean; lastSeen: number | null }[] }>(d.relayUrl, 'GET', '/api/agent/phones', { token: d.token });
    if (!r.phones.length) console.log('No paired phones.');
    for (const p of r.phones) console.log(`${p.online ? 'online ' : 'offline'} ${p.name}  [${p.id}]  last seen ${p.lastSeen ? new Date(p.lastSeen).toLocaleString() : 'never'}`);
  } catch (e) { console.error(`Could not reach relay: ${(e as Error).message}`); process.exitCode = 1; }
});
devices.command('revoke <id>').action(async (id: string) => {
  const d = loadDevice(); if (!d) { console.log('Not set up.'); return; }
  try { await relayHttp(d.relayUrl, 'DELETE', `/api/agent/phones/${encodeURIComponent(id)}`, { token: d.token }); } catch (e) { console.error(`Relay: ${(e as Error).message}`); process.exitCode = 1; return; }
  try { await localCall('POST', '/devices/forget', { id }); } catch {
    const { saveDevice } = await import('./store.js'); d.phones = d.phones.filter((p) => p.id !== id); saveDevice(d);
  }
  console.log('Revoked. The phone is disconnected and cannot unlock again.');
});

program.command('start').description('Start the background service').action(async () => { try { for (const m of await startAll()) console.log(m); } catch (e) { console.error((e as Error).message); process.exit(1); } });
program.command('stop').description('Stop the background service').action(async () => { for (const m of await stopAll()) console.log(m); });
program.command('restart').description('Restart the background service').action(async () => {
  await stopAll();
  const cfg = loadConfig(); if (cfg.localRelay) controlService('ccpocket-relay', 'restart');
  try { for (const m of await startAll()) console.log(m); } catch (e) { console.error((e as Error).message); process.exit(1); }
});
program.command('logs').description('Show the agent log').option('-n <lines>', 'number of lines', '100').option('-f, --follow', 'keep following').action((o: { n: string; follow?: boolean }) => tailLogs(Number(o.n), !!o.follow));
program.command('doctor').description('Check this PC and say how to fix problems').action(async () => { const ok = printChecks(await runDoctor()); console.log(ok ? '\nAll required checks passed.' : '\nSome checks failed; follow the arrows (→) above.'); process.exitCode = ok ? 0 : 1; });
program.command('uninstall').description('Remove the service, hooks and VS Code extension; restore your Claude settings')
  .option('--purge', 'also delete ~/.ccpocket (keys and paired phones)').action(async (o: { purge?: boolean }) => { for (const m of await uninstallAll(!!o.purge)) console.log(m); });

program.command('plugins').description('List installed plugins (folders in ~/.ccpocket/plugins)').action(() => {
  const { plugins, problems } = loadPlugins();
  console.log(`Plugin folder: ${pluginsDir()}`);
  if (!plugins.length && !problems.length) console.log('No plugins installed. See docs/plugins.md.');
  for (const p of plugins) console.log(`✓ ${p.info.id}: ${p.info.name} (${p.info.actions.map((a) => a.id).join(', ')})`);
  for (const pr of problems) console.log(`✗ ${pr}`);
});
program.command('update').description('Check for a new version, show what changed, verify it and install it (ccpocket never updates by itself)')
  .option('--check', 'only check, do not install').option('-y, --yes', 'do not ask').action(async (o: { check?: boolean; yes?: boolean }) => {
  const inst = detectInstall();
  const c = checkUpdate(inst);
  console.log(`ccpocket ${currentVersion()} (${inst.kind === 'git' ? 'source checkout' : 'npm install'}): ${c.detail}`);
  if (c.changes.length) { console.log('\nWhat changed:'); for (const l of c.changes) console.log(`  ${safeText(l)}`); console.log(''); }
  if (o.check || c.available === 0) return;
  if (!o.yes && !(await askYes('Install this update? [y/N] '))) { console.log('Not updated.'); return; }
  const r = applyUpdate(inst, c);
  for (const l of r.log) console.log(l);
  if (!r.ok) { process.exitCode = 1; return; }
  const cfg = loadConfig(); if (cfg.localRelay) controlService('ccpocket-relay', 'restart');
  controlService('ccpocket', 'restart');
  console.log('Updated and restarted. Reload the phone app once to get the new screens (it also refreshes itself).');
});
program.command('hook <event>').description('Internal: called by Claude Code hooks').option('--tag <t>').action(async (event: string) => { await hookCommand(event); });

// ---- guest sharing ----
const share = program.command('share').description('Share a copy of a project with a guest for a few hours (see docs/guest-sharing.md)')
  .argument('[project]', 'project folder', '.')
  .option('-g, --guest <name>', 'who you are sharing with')
  .option('-e, --expires <time>', 'how long, like 30m or 2h (at most 8h)', '2h')
  .option('-m, --mode <role>', 'read-only, edit, or edit+run (terminal in a container)', 'read-only')
  .option('--network', 'edit+run only: let the guest terminal reach the internet (off by default)')
  .option('-y, --yes', 'do not ask before sharing')
  .action(async (project: string, o: { guest?: string; expires: string; mode: string; network?: boolean; yes?: boolean }) => {
    const { resolve } = await import('node:path');
    await shareCommand(resolve(project), o);
  });
share.command('list').description('List shares').action(() => shareList());
share.command('watch <id>').description('Follow what the guest does and answer join requests').action((id: string) => watchShare(id));
share.command('end <id>').description('End a share now (the guest is cut off; their changes wait for review)').action((id: string) => shareEnd(id));
share.command('role <id> <role>').description('Change what the guest may do: read-only, edit, edit+run').action((id: string, role: string) => shareRole(id, role));
share.command('review <id>').description("Show the guest's changes and the risk report").option('--diff', 'print every change').action((id: string, o: { diff?: boolean }) => shareReview(id, o));
share.command('apply <id>').description("Put the guest's changes on a new branch share/<guest>-<date> (your branch is not touched)").option('-y, --yes', 'do not ask').action((id: string, o: { yes?: boolean }) => shareApply(id, o));
share.command('discard <id>').description("Throw away the guest's copy and changes").option('-y, --yes', 'do not ask').action((id: string, o: { yes?: boolean }) => shareDiscard(id, o));
program.command('guest-listener', { hidden: true }).allowUnknownOption().allowExcessArguments().description('Internal: the guest listener process (started by the service)')
  .action(async () => { await runGuestListener(process.argv.slice(3)); });

// ---- security ----
program.command('panic').description('End all shares, turn Funnel off, sign out every phone (they stay paired), close all terminals')
  .action(async () => {
    try { const r = await localCall<{ summary: string; phonesSignedOut: boolean }>('POST', '/panic', {}, 120_000); console.log(r.summary); if (!r.phonesSignedOut) process.exitCode = 1; }
    catch (e) { console.error(`ccpocket is not running (${(e as Error).message}). Nothing is shared and no terminals are open while it is stopped. To also sign out phones, start it and run panic again.`); process.exitCode = 1; }
  });
program.command('unlock').description('Allow password sign-in on phones again after too many wrong passwords switched it off')
  .action(async () => {
    const d = loadDevice(); if (!d) { console.error('Not set up. Run: ccpocket init'); process.exit(1); }
    try {
      const r = await relayHttp<{ wasLocked: boolean }>(d.relayUrl, 'POST', '/api/agent/unlock', { token: d.token, body: {} });
      appendAudit('unlock', { wasLocked: r.wasLocked });
      console.log(r.wasLocked ? 'Password sign-in works again.' : 'Password sign-in was not locked (the wrong-try count was reset anyway).');
    } catch (e) { console.error(`Could not reach the relay: ${(e as Error).message}`); process.exitCode = 1; }
  });
program.command('rotate').description("Replace this PC's keys and relay token; every phone is removed and pairs again")
  .option('-y, --yes', 'do not ask').action(async (o: { yes?: boolean }) => {
    const d = loadDevice(); if (!d) { console.error('Not set up. Run: ccpocket init'); process.exit(1); }
    console.log(`This gives ${d.name} a new key pair and a new relay token; the old ones stop working at once.`);
    console.log(`Every paired phone (${d.phones.length}) is removed and has to pair again by scanning a new QR code.`);
    if (!o.yes && !(await askYes('Rotate now? [y/N] '))) { console.log('Nothing changed.'); return; }
    const running = await localCall('GET', '/status').then(() => true).catch(() => false);
    let phones = 0;
    try {
      if (running) phones = (await localCall<{ phones: number }>('POST', '/rotate', {}, 60_000)).phones;
      else { const r = await rotateDevice(d); saveDevice(r.next); phones = r.phones; appendAudit('rotate', { phones, serviceStopped: true }); }
    } catch (e) { console.error(`Not rotated, nothing changed: ${(e as Error).message}`); process.exit(1); }
    console.log(`Done. New keys and token; ${phones} phone(s) removed.`);
    if (o.yes) { console.log('Pair a phone again with: ccpocket pair'); return; }
    if (await askYes('Pair a phone now? [y/N] ')) { await ensureRunning(); await pairFlow(); }
    else console.log('Pair a phone later with: ccpocket pair');
  });
program.command('audit').description('Show the audit log and check that it has not been changed').option('-n <lines>', 'how many recent entries', '40').action((o: { n: string }) => {
  const r = verifyAudit();
  for (const e of r.entries.slice(-Number(o.n))) console.log(`${e.at}  ${e.event.padEnd(18)} ${safeText(JSON.stringify(e.detail))}`);
  console.log(r.ok ? `\n✓ ${r.lines} entries, chain intact (${auditPath()})` : `\n✗ ${r.problem}${r.badLine ? ` (line ${r.badLine})` : ''} — ${auditPath()}`);
  if (!r.ok) process.exitCode = 1;
});

const hooks = program.command('hooks').description('Show, install or remove the Claude Code hooks');
hooks.command('install').option('-y, --yes', 'do not ask before writing').action(async (o: { yes?: boolean }) => { await installHooksInteractive(!!o.yes); });
hooks.command('uninstall').action(() => { console.log(`Hooks: ${uninstallHooks()}`); });

void loadLocal;
program.parseAsync(process.argv).catch((e) => { console.error((e as Error).message); process.exit(1); });
