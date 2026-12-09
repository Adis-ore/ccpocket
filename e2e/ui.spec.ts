import { expect, test, type Page } from '@playwright/test';
import { startStack, type Stack } from './stack';

let stack: Stack;
test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
test.beforeAll(async () => { process.env.FAKE_CLAUDE_LINES = '120'; stack = await startStack(); });
test.afterAll(async () => { await stack?.stop(); delete process.env.FAKE_CLAUDE_LINES; });

async function pair(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(stack.pairUrl);
  await page.getByTestId('create-passkey').click();
  await expect(page.getByTestId('approval-code')).toBeVisible();
  await stack.approve();
  await expect(page.getByTestId('project-card')).toHaveCount(1, { timeout: 20_000 });
  return cdp;
}

test('terminal scrolls by touch, keys fit on screen, screenshots', async ({ page }, info) => {
  const cdp = await pair(page);
  await page.screenshot({ path: info.outputPath('projects.png') });
  await page.getByTestId('project-card').click();
  const term = page.getByTestId('terminal');
  await expect(term).toContainText('line 120', { timeout: 20_000 });
  await page.screenshot({ path: info.outputPath('terminal.png') });

  // every quick key is visible without scrolling the page
  const vh = page.viewportSize()!.height;
  for (const k of ['Esc', 'Tab', '⇧Tab', 'Ctrl+C', '↑', 'Enter', '1', '2', '3', '←', '↓', '→']) {
    const b = await page.getByTestId(`key-${k}`).boundingBox();
    expect(b && b.y + b.height <= vh && b.height >= 40, k).toBeTruthy();
  }

  const y0 = Number(await term.getAttribute('data-scroll-y'));
  const box = (await term.boundingBox())!;
  const x = box.x + box.width / 2;
  // swipe down = scroll back in history
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: box.y + 100 }] });
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: box.y + 100 + i * 25 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => Number(await term.getAttribute('data-scroll-y'))).toBeLessThan(y0);
  await expect(page.getByTestId('latest')).toBeVisible();
  await page.screenshot({ path: info.outputPath('terminal-scrolled.png') });
  await page.getByTestId('latest').click();
  await expect(page.getByTestId('latest')).toBeHidden();

  await page.goto(stack.origin + '/app/settings');
  await page.screenshot({ path: info.outputPath('settings.png') });
});
