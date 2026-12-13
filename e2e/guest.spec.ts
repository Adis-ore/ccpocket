import { expect, test, type Page } from '@playwright/test';
import { fork, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * The guest page in a real browser, against the real (built) guest listener process. The listener is forked the way
 * the agent does it; this test plays the agent: it adds a share, answers the join request, changes the role, ends it.
 */
const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'packages/agent/dist/cli.js');
const ui = join(root, 'packages/web/dist-guest');
const IMAGE = process.env.CCPOCKET_TEST_IMAGE ?? 'alpine/git:latest';
const hasImage = spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const LIMITS = { cpus: 1, memoryMb: 512, pids: 128, fileMb: 50, tmpMb: 64, network: false, diskMb: 100 };

type FromListener = { t: string; id?: string; joinId?: string; kind?: string; path?: string; detail?: string; port?: number };
let tmp = '';
let child: ChildProcess;
let base = '';
const got: FromListener[] = [];

test.beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ccp-guest-e2e-')));
  // the listener checks the origin of every write; pick the port first so the origin is known
  const port = 20000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  child = fork(cli, ['guest-listener', '--port', String(port), '--origin', base, '--ui', ui], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CCPOCKET_HOME: join(tmp, 'home') }, cwd: tmp, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'json',
  });
  await new Promise<void>((ok, fail) => {
    const t = setTimeout(() => fail(new Error('guest listener did not start')), 15_000);
    child.on('message', (m: FromListener) => { got.push(m); if (m.t === 'ready') { clearTimeout(t); ok(); } });
  });
});
test.afterAll(async () => {
  child.send({ t: 'stop' });
  await new Promise((r) => { child.once('exit', r); setTimeout(r, 8000); });
  rmSync(tmp, { recursive: true, force: true });
});

let n = 0;
function addShare(mode: 'read-only' | 'edit' | 'edit+run') {
  const id = `s${(0xe2e000 + ++n).toString(16).padStart(12, '0')}`;
  const work = join(tmp, 'home', 'shares', id, 'work');
  mkdirSync(join(work, 'src'), { recursive: true });
  writeFileSync(join(work, 'src', 'app.ts'), 'export const hello = "world";\n');
  writeFileSync(join(work, 'README.md'), '# demo\n');
  const token = randomBytes(24).toString('base64url');
  const code = 'ABCD-EFGH';
  child.send({ t: 'share.add', share: { id, guest: 'Sam', projectName: 'demo-app', mode, expiresAt: Date.now() + 3_600_000, work, inviteHash: sha256(token), codeHash: sha256('ABCDEFGH'), image: hasImage ? IMAGE : '', limits: LIMITS } });
  return { id, token, code, work, invite: `${base}/g/${id}#${token}` };
}
async function joinAs(page: Page, s: ReturnType<typeof addShare>, code = s.code) {
  await page.goto(s.invite);
  await expect(page.getByRole('heading', { name: 'Join a shared project' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe(''); // the token left the address bar at once
  await page.getByLabel('One-time code').fill(code.toLowerCase());
  await page.getByRole('button', { name: 'Join' }).click();
}
async function approve(id: string) {
  await expect.poll(() => got.find((m) => m.t === 'join' && m.id === id)?.joinId).toBeTruthy();
  const j = got.find((m) => m.t === 'join' && m.id === id)!;
  child.send({ t: 'join.decision', id, joinId: j.joinId, approve: true });
}

test('a guest joins with the link and the code, edits a file, sees a role change live, and is cut off when it ends', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const s = addShare('edit');

  await joinAs(page, s, 'WRONG-CODE');
  await expect(page.getByRole('alert')).toContainText('Wrong code');
  await page.getByLabel('One-time code').fill(s.code);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for the owner' })).toBeVisible();
  await approve(s.id);

  await expect(page.getByRole('heading', { name: 'demo-app' })).toBeVisible();
  await expect(page.locator('.chip')).toContainText('can edit');
  await page.getByRole('button', { name: 'app.ts' }).click();
  const area = page.getByLabel('File contents'); // the CodeMirror editor
  await expect(area).toHaveText('export const hello = "world";');
  await expect(page.locator('.cm-content .tok-keyword, .cm-content span').first()).toBeVisible(); // highlighted as TypeScript
  // select all and type, as a person would (fill() on an editable div differs between desktop and touch emulation)
  await area.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('export const hello = "guest";\n');
  await expect(page.locator('.dirty')).toBeVisible();
  await area.press('Control+s');
  await expect(page.locator('.status')).toHaveText('Saved in the copy.');
  expect(readFileSync(join(s.work, 'src', 'app.ts'), 'utf8')).toBe('export const hello = "guest";\n');
  expect(got.some((m) => m.t === 'event' && m.id === s.id && m.kind === 'save' && m.path === 'src/app.ts')).toBe(true);

  // the owner lowers the role: the page follows at once
  child.send({ t: 'share.mode', id: s.id, mode: 'read-only' });
  await expect(page.locator('.notice')).toContainText('read-only');
  await expect(page.locator('.cm-host')).toHaveClass(/\bro\b/);
  await area.click();
  await page.keyboard.type('zzz');
  await expect(area).not.toContainText('zzz');
  await expect(page.getByRole('button', { name: 'Save (Ctrl+S)' })).toBeHidden();

  // file names and contents are shown as text, never as HTML
  writeFileSync(join(s.work, '<img src=x onerror=alert(1)>.md'), '<script>alert(2)</script>');
  await page.getByRole('button', { name: 'Reload the file list' }).click();
  await page.getByRole('button', { name: '<img src=x onerror=alert(1)>.md' }).click();
  await expect(area).toHaveText('<script>alert(2)</script>');

  child.send({ t: 'share.end', id: s.id, reason: 'ended by the owner' });
  await expect(page.getByRole('heading', { name: 'The share has ended' })).toBeVisible();
  expect(errors.filter((e) => !/401|404|Failed to load resource/.test(e))).toEqual([]);
});

test('without the full link there is nothing to do; a reload after joining keeps the session', async ({ page }) => {
  const s = addShare('read-only');
  await page.goto(`${base}/g/${s.id}`);
  await expect(page.getByRole('heading', { name: 'Open your invite link' })).toBeVisible();
  await joinAs(page, s);
  await approve(s.id);
  await expect(page.getByRole('heading', { name: 'demo-app' })).toBeVisible();
  await expect(page.locator('.chip')).toContainText('can look');
  await expect(page.getByRole('button', { name: 'Create a new file' })).toBeHidden();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'demo-app' })).toBeVisible();
  child.send({ t: 'share.end', id: s.id, reason: 'done' });
});

test('edit+run: the terminal runs in the container and its output shows up', async ({ page }) => {
  test.skip(!hasImage, `needs Docker and the ${IMAGE} image`);
  const s = addShare('edit+run');
  await joinAs(page, s);
  await approve(s.id);
  await page.getByRole('button', { name: 'Open terminal' }).click();
  await page.locator('.term-box').click();
  await page.keyboard.type('echo "IN-BOX-$((6*7))" > /work/from-terminal.txt; cat /work/from-terminal.txt\n');
  await expect(page.locator('.term-box .xterm-rows')).toContainText('IN-BOX-42', { timeout: 60_000 });
  expect(readFileSync(join(s.work, 'from-terminal.txt'), 'utf8')).toBe('IN-BOX-42\n');
  expect(got.some((m) => m.t === 'event' && m.id === s.id && m.kind === 'command')).toBe(true);
  child.send({ t: 'share.end', id: s.id, reason: 'done' });
  await expect(page.getByRole('heading', { name: 'The share has ended' })).toBeVisible();
});
