import { expect, test } from '@playwright/test';
import { startStack, type Stack } from './stack';

let stack: Stack;
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(async () => { await stack?.stop(); });

test('service worker shows pushes unless the project is on screen', async ({ page, context, browser }) => {
  // grant notifications in this test's browser context (Playwright's own grant is ignored by headless Chromium)
  const b = await browser.newBrowserCDPSession();
  const { browserContextIds } = await b.send('Target.getBrowserContexts');
  for (const id of browserContextIds) await b.send('Browser.setPermission', { permission: { name: 'notifications' }, setting: 'granted', origin: stack.origin, browserContextId: id });
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  let registrationId = '';
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { if (e.registrations[0]) registrationId = e.registrations[0].registrationId; });
  await cdp.send('ServiceWorker.enable');

  await page.goto(stack.pairUrl);
  await page.getByTestId('create-passkey').click();
  await stack.approve();
  await expect(page.getByTestId('project-card')).toHaveCount(1, { timeout: 20_000 });
  console.log('PERM1', await page.evaluate(() => Notification.permission), page.url());
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => registrationId, { timeout: 10_000 }).not.toBe('');
  const href = (await page.getByTestId('project-card').getAttribute('href'))!;
  const projectId = href.split('/').pop()!;

  const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => n.body));
  const deliver = (data: object) => cdp.send('ServiceWorker.deliverPushMessage', { origin: stack.origin, registrationId, data: JSON.stringify(data) });

  // app open on the project list: a system notification is shown
  await deliver({ title: 'ccpocket', body: 'Claude finished in my-app', projectId });
  await expect.poll(shown, { timeout: 10_000 }).toContain('Claude finished in my-app');

  // project on screen and visible: no system notification (the in-app banner covers it)
  await page.getByTestId('project-card').click();
  await expect(page.getByTestId('tab-terminal')).toBeVisible();
  await deliver({ title: 'ccpocket', body: 'second one', projectId });
  await page.waitForTimeout(1000);
  expect(await shown()).not.toContain('second one');

  // a push for another project still shows
  await deliver({ title: 'ccpocket', body: 'other project', projectId: 'zzz' });
  await expect.poll(shown, { timeout: 10_000 }).toContain('other project');
});
