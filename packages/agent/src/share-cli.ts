import { existsSync, readFileSync } from 'node:fs';
import { createInterface, type Interface } from 'node:readline/promises';
import { ShareMode, type JoinRequest, type ShareEvent } from '@ccpocket/shared';
import { localCall } from './local-client.js';
import { loadConfig } from './store.js';
import { MAX_CLOCK_SKEW_MS, clockSkew } from './doctor.js';
import { appendAudit } from './audit.js';
import { createSnapshot, fmtBytes, planSnapshot, type SnapshotPlan } from './share-copy.js';
import { DEFAULT_IMAGE, detectRuntime, ensureImage, imageExists } from './sandbox.js';
import { applyToBranch, parsePatch, riskReport, sanitizeForTerminal as safe, type Finding } from './share-patch.js';
import {
  DEFAULT_SHARE_MS, MAX_SHARE_MS, SHARE_ID, deleteShareFiles, listShares, loadShare, newShareId, parseDuration, patchPathOf, saveShare, shareDirOf,
  type ShareMeta,
} from './share-store.js';

const MODE_TEXT: Record<ShareMode, string> = {
  'read-only': 'can look at files, nothing else',
  edit: 'can look at and change files in a copy (no terminal)',
  'edit+run': 'can change files and use a terminal inside a container (no network)',
};
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fail = (msg: string): never => { console.error(msg); process.exit(1); };

async function ask(rl: Interface, q: string, signal?: AbortSignal): Promise<boolean> {
  try { const a = (await rl.question(q, { signal })).trim().toLowerCase(); return a === 'y' || a === 'yes'; }
  catch { return false; }
}

function printPlan(plan: SnapshotPlan, guest: string, mode: ShareMode, ms: number) {
  console.log(`\nShare ${plan.name} with ${guest} for ${ms >= 3_600_000 ? `${+(ms / 3_600_000).toFixed(1)} hour(s)` : `${Math.round(ms / 60_000)} minutes`}.`);
  console.log(`Role: ${mode} — ${guest} ${MODE_TEXT[mode]}.`);
  console.log(`\n${guest} gets a copy of ${plan.include.length} files (${fmtBytes(plan.bytes)})${plan.git ? ` from your last commit${plan.git.branch ? ` on ${plan.git.branch}` : ''}` : ''}.`);
  if (plan.git?.uncommitted) console.log(`  Not included: ${plan.git.uncommitted} uncommitted change(s). Commit first if ${guest} should see them.`);
  if (!plan.git && plan.ignored.length) console.log(`  Not included: ${plan.ignored.length} item(s) your .gitignore ignores (${plan.ignored.slice(0, 4).map(safe).join(', ')}${plan.ignored.length > 4 ? ', …' : ''}).`);
  if (plan.excluded.length) {
    console.log('\nLeft out because they may hold secrets or cannot be shared:');
    for (const e of plan.excluded.slice(0, 40)) console.log(`  ${safe(e.path).padEnd(40)} ${e.why}`);
    if (plan.excluded.length > 40) console.log(`  … and ${plan.excluded.length - 40} more`);
  } else console.log('\nNo secret files found.');
  console.log('\nYour real project is never changed by the guest. Their changes come back to you as a patch you review.');
}

/** `ccpocket share <project>` */
export async function shareCommand(project: string, o: { guest?: string; expires: string; mode: string; network?: boolean; yes?: boolean }) {
  const mode = ShareMode.safeParse(o.mode);
  if (!mode.success) fail(`--mode must be read-only, edit or edit+run (got "${o.mode}")`);
  let m: ShareMode = mode.data!;
  const ms = parseDuration(o.expires) ?? fail(`--expires: use minutes or hours, like 30m or 2h (got "${o.expires}")`);
  if (ms > MAX_SHARE_MS) fail('A share can last at most 8 hours.');
  if (ms < 60_000) fail('A share must last at least a minute.');
  try { await localCall('GET', '/status'); } catch { fail('ccpocket is not running. Start it with: ccpocket start'); }
  // fail closed: invite links and time limits depend on this PC's clock
  const skew = await clockSkew(loadConfig().relayUrl);
  if (skew !== null && Math.abs(skew) > MAX_CLOCK_SKEW_MS) fail(`This PC's clock is ${Math.round(Math.abs(skew) / 60_000)} minutes off. Invites and time limits depend on it, so ccpocket will not share. Turn on network time (Linux: timedatectl set-ntp true) and try again.`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    let guest = (o.guest ?? '').trim();
    while (!guest) guest = (await rl.question('Guest name (who are you sharing with?): ')).trim();
    if (guest.length > 60 || /[\u0000-\u001f\u007f<>"]/.test(guest)) fail('The guest name must be 1–60 normal characters.');

    let plan: SnapshotPlan;
    try { plan = planSnapshot(project); } catch (e) { return fail((e as Error).message); }

    const image = loadConfig().sandboxImage || DEFAULT_IMAGE;
    const rt = detectRuntime();
    if (m === 'edit+run' && !rt) {
      console.log('\nNo Docker or Podman found, so the guest cannot have a terminal. ccpocket never runs guest commands outside a container.');
      if (!(await ask(rl, `Share without a terminal (role "edit") instead? [y/N] `))) fail('Not shared.');
      m = 'edit';
    }
    printPlan(plan, guest, m, ms);
    if (!o.yes && !(await ask(rl, '\nShare now? [y/N] '))) fail('Not shared.');

    if (rt && m === 'edit+run') {
      if (!imageExists(rt, image) && image === DEFAULT_IMAGE && !o.yes && !(await ask(rl, `The guest terminal needs a sandbox image (${image}, about 200 MB, built once with ${rt.bin}). Build it now? [y/N] `))) fail('Not shared.');
      const r = ensureImage(rt, image, (l) => console.log(l));
      if (!r.ok) fail(r.note);
    }

    const id = newShareId();
    const dir = shareDirOf(id);
    console.log('\nMaking the copy…');
    let snap;
    try { snap = createSnapshot(plan, dir, `Snapshot of ${plan.name} shared with ${guest}`); }
    catch (e) { deleteShareFiles(id); return fail(`Could not make the copy: ${(e as Error).message}`); }
    const now = Date.now();
    const meta: ShareMeta = {
      id, project: plan.project, projectName: plan.name, guest, mode: m, createdAt: now, expiresAt: now + ms, startedAt: null, state: 'ready',
      endedAt: null, endReason: null, git: !!plan.git, baseCommit: plan.git?.head ?? null, baseBranch: plan.git?.branch ?? null, gitPrefix: plan.git?.prefix ?? '',
      snapshotCommit: snap.snapshotCommit, excluded: plan.excluded.slice(0, 5000), image: rt ? image : '', network: !!o.network,
      joined: false, patch: null, appliedBranch: null, error: null,
    };
    saveShare(meta);
    let started: { invite: string; code: string; expiresAt: number };
    try { started = await localCall('POST', '/shares/start', { id }, 120_000); }
    catch (e) { deleteShareFiles(id); return fail(`Could not start sharing: ${(e as Error).message}`); }

    console.log(`\nSend ${guest} these two things in TWO separate messages:\n`);
    console.log(`  1. Invite link:\n     ${started.invite}\n`);
    console.log(`  2. One-time code:  ${started.code}\n`);
    console.log(`The share ends at ${time(started.expiresAt)}. You must allow ${guest} in (here or in the ccpocket app).`);
    console.log(`End it any time: ccpocket share end ${id}   ·   Panic: ccpocket panic\n`);
    rl.close();
    await watchShare(id);
  } finally { rl.close(); }
}

/** Live view of a share in the terminal; answers join requests. Ctrl+C stops watching (the share keeps running). */
export async function watchShare(id: string) {
  if (!SHARE_ID.test(id)) fail('not a share id');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const asked = new Set<string>();
  let since = 0;
  try {
    for (;;) {
      let r: { events: ShareEvent[]; joins: JoinRequest[]; active: boolean };
      try { r = await localCall('GET', `/shares/watch?id=${id}&since=${since}&wait=25`, undefined, 40_000); }
      catch (e) { console.error(`Lost contact with ccpocket: ${(e as Error).message}`); return; }
      for (const e of r.events) { since = Math.max(since, e.seq); console.log(`${time(e.at)}  ${safe(e.text)}`); }
      for (const j of r.joins) {
        if (asked.has(j.joinId)) continue;
        asked.add(j.joinId);
        const ac = new AbortController();
        // if the owner answers on the phone first, stop asking here
        const poll = setInterval(() => {
          void localCall<{ joins: JoinRequest[] }>('GET', '/shares').then((s) => { if (!s.joins.some((x) => x.joinId === j.joinId)) ac.abort(); }).catch(() => undefined);
        }, 2000);
        const yes = await ask(rl, `Allow "${safe(j.guest)}" to join ${safe(j.projectName)} (${j.mode})? [y/N] `, ac.signal);
        clearInterval(poll);
        if (ac.signal.aborted) { console.log('\n(answered in the app)'); continue; }
        const d = await localCall<{ ok: boolean }>('POST', '/shares/decide', { joinId: j.joinId, approve: yes }).catch(() => ({ ok: false }));
        if (!d.ok) console.log('(this request was already answered or has expired)');
      }
      if (!r.active && !r.joins.length) {
        const meta = loadShare(id);
        if (meta && meta.state !== 'active') { console.log(`\nThe share has ended. Review the changes: ccpocket share review ${id}`); return; }
      }
    }
  } finally { rl.close(); }
}

export async function shareList() {
  const all = listShares();
  if (!all.length) { console.log('No shares. Start one with: ccpocket share <project> --guest "<name>"'); return; }
  for (const m of all) {
    const when = m.state === 'active' ? `until ${time(m.expiresAt)}` : m.endedAt ? `ended ${new Date(m.endedAt).toLocaleString()}` : '';
    const changes = m.patch ? `${m.patch.files} file(s) changed` : m.error ? `error: ${m.error}` : '';
    console.log(`${m.id}  ${m.state.padEnd(9)} ${safe(m.guest).padEnd(14)} ${safe(m.projectName).padEnd(18)} ${m.mode.padEnd(9)} ${when}  ${changes}${m.appliedBranch ? `  → ${m.appliedBranch}` : ''}`);
  }
}

export async function shareEnd(id: string) {
  const meta = loadShareOrFail(id);
  if (meta.state !== 'active') fail(`This share is already ${meta.state}.`);
  await localCall('POST', '/shares/end', { id }, 180_000).catch((e: Error) => fail(e.message));
  console.log(`Ended. Review the changes: ccpocket share review ${id}`);
}

export async function shareRole(id: string, mode: string) {
  const m = ShareMode.safeParse(mode);
  if (!m.success) fail('role must be read-only, edit or edit+run');
  const r = await localCall<{ ok: boolean; error?: string }>('POST', '/shares/role', { id, mode: m.data }).catch((e: Error) => fail(e.message));
  console.log(r.ok ? `Role changed to ${m.data}.` : r.error);
}

function loadShareOrFail(id: string): ShareMeta {
  if (!SHARE_ID.test(id)) fail(`"${id}" is not a share id. See: ccpocket share list`);
  const meta = loadShare(id);
  return meta ?? fail(`No share ${id}. See: ccpocket share list`);
}

function readPatch(meta: ShareMeta): string {
  if (meta.state === 'active') fail(`This share is still running. End it first: ccpocket share end ${meta.id}`);
  const p = patchPathOf(meta.id);
  if (!existsSync(p)) fail(meta.error ? `No patch: ${meta.error}` : 'There is no patch for this share.');
  return readFileSync(p, 'utf8');
}

const LEVEL = { high: 'HIGH  ', medium: 'MEDIUM', info: 'info  ' } as const;
function printFindings(fs: Finding[]) {
  if (!fs.length) { console.log('Nothing on the risk list. Still read the changes before applying.'); return; }
  console.log('Risk report — read these before applying:');
  for (const f of fs) console.log(`  ${LEVEL[f.level]} ${safe(f.file)}${f.line ? `:${f.line}` : ''}  ${f.why}${f.count > 1 ? ` (${f.count} places)` : ''}`);
}

export async function shareReview(id: string, o: { diff?: boolean }) {
  const meta = loadShareOrFail(id);
  const text = readPatch(meta);
  const parsed = parsePatch(text);
  console.log(`Share ${meta.id}: ${safe(meta.projectName)} with ${safe(meta.guest)} (${meta.mode}), ${meta.state}${meta.endReason ? ` — ${safe(meta.endReason)}` : ''}`);
  if (!parsed.files.length) { console.log('No changes.'); return; }
  console.log(`\n${parsed.files.length} file(s) changed:`);
  for (const f of parsed.files) console.log(`  ${{ added: 'A', modified: 'M', deleted: 'D' }[f.status]} ${safe(f.path)}${f.binary ? '  (binary)' : `  +${f.addedCount} −${f.removedCount}`}`);
  console.log('');
  if (parsed.blocked.length) { console.log('Cannot be applied:'); for (const b of parsed.blocked) console.log(`  ✗ ${safe(b)}`); console.log(''); }
  printFindings(riskReport(parsed));
  if (o.diff) { console.log('\n' + '─'.repeat(60)); console.log(safe(text)); }
  else console.log(`\nSee every change: ccpocket share review ${id} --diff   (patch file: ${patchPathOf(id)})`);
  if (!parsed.blocked.length && meta.state === 'ended') console.log(`Apply to a new branch: ccpocket share apply ${id}    Throw away: ccpocket share discard ${id}`);
}

export async function shareApply(id: string, o: { yes?: boolean }) {
  const meta = loadShareOrFail(id);
  if (meta.state === 'applied') fail(`Already applied to branch ${meta.appliedBranch}.`);
  if (meta.state !== 'ended') fail(`This share is ${meta.state}.`);
  const text = readPatch(meta);
  const parsed = parsePatch(text);
  if (parsed.blocked.length) { console.log('This patch cannot be applied:'); for (const b of parsed.blocked) console.log(`  ✗ ${safe(b)}`); process.exit(1); }
  if (!parsed.files.length) fail('There are no changes to apply.');
  if (!meta.git || !meta.baseCommit) fail(`${meta.projectName} is not a git repository, so ccpocket cannot put the changes on a separate branch. Review ${patchPathOf(id)} and apply it yourself (git apply), or make the project a git repository and share again.`);
  const findings = riskReport(parsed);
  printFindings(findings);
  console.log(`\nThis creates a NEW branch in ${safe(meta.project)} from the commit you shared. Your current branch and files are not touched.`);
  if (!o.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (findings.some((f) => f.level === 'high')) {
        const a = (await rl.question('There are HIGH-risk items above. Type "apply" to go ahead: ')).trim();
        if (a !== 'apply') fail('Not applied.');
      } else if (!(await ask(rl, 'Apply? [y/N] '))) fail('Not applied.');
    } finally { rl.close(); }
  }
  try {
    const r = applyToBranch({ project: meta.project, baseCommit: meta.baseCommit!, gitPrefix: meta.gitPrefix, patchPath: patchPathOf(id), guest: meta.guest, shareId: id, shareDir: shareDirOf(id), when: new Date() });
    meta.state = 'applied'; meta.appliedBranch = r.branch; saveShare(meta);
    deleteShareFiles(id, ['share.json', 'changes.patch', 'events.jsonl']);
    appendAudit('share.apply', { id, branch: r.branch, files: parsed.files.length });
    console.log(`\nDone. ${safe(meta.guest)}'s changes are on the new branch ${r.branch}.${meta.baseBranch ? ` Your branch ${meta.baseBranch} was not changed.` : ''}`);
    console.log(`Look at them:  git -C "${meta.project}" log -p ${r.branch} -1`);
    console.log(`Use them:      git switch ${r.branch}   (then test before merging)`);
  } catch (e) { fail(`Not applied: ${(e as Error).message}`); }
}

export async function shareDiscard(id: string, o: { yes?: boolean }) {
  const meta = loadShareOrFail(id);
  if (meta.state === 'active') fail(`This share is still running. End it first: ccpocket share end ${id}`);
  if (!o.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ok = await ask(rl, `Throw away ${safe(meta.guest)}'s copy and changes for ${safe(meta.projectName)}? This cannot be undone. [y/N] `);
    rl.close();
    if (!ok) fail('Kept.');
  }
  deleteShareFiles(id, ['share.json', 'events.jsonl']);
  meta.state = 'discarded'; meta.patch = null; saveShare(meta);
  appendAudit('share.discard', { id });
  console.log('Discarded.');
}
