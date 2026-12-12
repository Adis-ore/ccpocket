import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startStack, type Stack } from './stack';

let stack: Stack;
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(async () => { await stack?.stop(); });

async function virtualAuthenticator(page: Page): Promise<{ cdp: CDPSession; id: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { cdp, id: authenticatorId };
}

test('pair, unlock, run a prompt, finish event, lock, step-up, revoke', async ({ page }) => {
  page.on('pageerror', (e) => console.log('PAGEERR', e.message)); page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()));
  const { cdp, id } = await virtualAuthenticator(page);

  // ---- pairing (QR link) ----
  await page.goto(stack.pairUrl);
  await page.getByTestId('phone-name').fill('Pixel 7');
  await page.getByTestId('create-passkey').click();
  await expect(page.getByTestId('approval-code')).toBeVisible();
  const shown = await page.getByTestId('approval-code').innerText();
  const terminalCode = await stack.approve();
  expect(shown).toBe(terminalCode); // phone and PC derived the same code
  await expect(page.getByTestId('project-card')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('project-card')).toContainText('my-app');
  await expect(page.getByTestId('status')).toHaveText('offline');

  // ---- open the project, send a prompt, see output ----
  await page.getByTestId('project-card').click();
  await expect(page.getByTestId('terminal')).toContainText('Fake Claude', { timeout: 20_000 });
  await page.getByTestId('prompt').fill('write hello');
  await page.getByTestId('send').click();
  await expect(page.getByTestId('terminal')).toContainText('Do you want to proceed?', { timeout: 20_000 });

  // approving a numbered prompt needs a fresh passkey check; the virtual authenticator provides it
  await page.getByTestId('key-1').click();
  await expect(page.getByTestId('terminal')).toContainText('Approved.', { timeout: 20_000 });
  // Stop hook -> in-app banner + finished chip
  await expect(page.getByTestId('banner')).toContainText('Claude finished in my-app', { timeout: 20_000 });
  await page.getByTestId('tab-activity').click();
  await expect(page.getByTestId('timeline')).toContainText('finished');

  // ---- Changes tab: commit works; push is refused without a fresh passkey check ----
  writeFileSync(join(stack.project, 'hello.txt'), 'hi');
  await page.getByTestId('tab-changes').click();
  await expect(page.getByTestId('branch')).toBeVisible();
  await page.getByTestId('commit-msg').fill('add hello');
  await page.getByTestId('commit').click();
  await expect(page.getByTestId('git-out')).toContainText('add hello', { timeout: 20_000 });

  // Make the server-side step-up stale while the page still believes it is valid -> relay must refuse.
  const db = new Database(stack.dbPath); db.prepare('UPDATE sessions SET last_step_up=0').run(); db.close();
  await cdp.send('WebAuthn.setUserVerified', { authenticatorId: id, isUserVerified: false });
  await page.getByTestId('push').click();
  await expect(page.getByText('Fingerprint check needed').first()).toBeVisible({ timeout: 20_000 });
  const remoteRefs = () => execFileSync('git', ['--git-dir', stack.remote, 'branch', '--list'], { encoding: 'utf8' }).trim();
  expect(remoteRefs()).toBe(''); // nothing was pushed
  // the fingerprint fails (not verified): still no push
  await page.getByTestId('push').click();
  await page.waitForTimeout(1500);
  expect(remoteRefs()).toBe('');
  // verification works again: push goes through
  await cdp.send('WebAuthn.setUserVerified', { authenticatorId: id, isUserVerified: true });
  await page.getByTestId('push').click();
  await expect.poll(remoteRefs, { timeout: 20_000 }).toContain('main');

  // ---- PC unreachable (Tailscale off on the phone): say so and offer the fix instead of "Failed to fetch" ----
  // __blockWs lets the test make only the live link fail (points it at a closed port) while the API still works.
  await page.addInitScript(() => {
    const w = window as unknown as { __blockWs?: boolean; WebSocket: typeof WebSocket };
    const Real = w.WebSocket;
    w.WebSocket = class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) { super(w.__blockWs ? 'ws://127.0.0.1:9/' : url, protocols); }
    };
  });
  const blockLink = (on: boolean) => page.evaluate((v) => { (window as unknown as { __blockWs: boolean }).__blockWs = v; }, on);
  await page.goto(stack.origin + '/app');
  await expect(page.getByTestId('locked')).toBeVisible(); // a fresh load always starts locked
  await page.context().setOffline(true);
  await page.getByTestId('unlock-passkey').click();
  await expect(page.getByTestId('unreachable')).toContainText("Can't reach your PC");
  await expect(page.getByTestId('open-tailscale')).toHaveAttribute('href', /^intent:.*package=com\.tailscale\.ipn/);
  await page.context().setOffline(false);
  await blockLink(true);
  await page.getByTestId('retry').click(); // the PC answers again: unlocked
  await expect(page.getByTestId('locked')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('unreachable')).toBeVisible({ timeout: 20_000 }); // ...but the live link can't get through
  await blockLink(false);
  await page.getByTestId('retry').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('unreachable')).toHaveCount(0);

  // ---- auto-lock after inactivity hides everything ----
  await page.evaluate(() => localStorage.setItem('ccp.autolock', '1500'));
  await page.mouse.click(5, 5); // any input re-arms the timer with the new value
  await page.waitForTimeout(2500); // then no input -> locks
  await expect(page.getByTestId('locked')).toBeVisible();
  await expect(page.getByTestId('project-card')).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem('ccp.autolock', '120000'));

  // ---- unlock again, then revoke from the PC: phone is cut off ----
  await page.getByTestId('unlock-passkey').click();
  await expect(page.getByTestId('project-card')).toHaveCount(1, { timeout: 20_000 });
  const listing = stack.run(['devices']);
  const phoneId = /\[([0-9a-f-]+)\]/.exec(listing)![1]!;
  stack.run(['devices', 'revoke', phoneId]);
  await expect(page).toHaveURL(stack.origin + '/', { timeout: 20_000 });
  expect(await page.evaluate(() => localStorage.getItem('ccp.paired'))).toBeNull(); // keys wiped
  await page.goto(stack.origin + '/app');
  await expect(page.getByTestId('project-card')).toHaveCount(0);
});
