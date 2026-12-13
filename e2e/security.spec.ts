import { expect, test } from '@playwright/test';
import { startStack, type Stack } from './stack';

let stack: Stack;
test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(async () => { await stack?.stop(); });

async function pair(page: import('@playwright/test').Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(stack.pairUrl);
  await page.getByTestId('create-passkey').click();
  await expect(page.getByTestId('approval-code')).toBeVisible();
  await stack.approve();
  await expect(page.getByTestId('project-card')).toHaveCount(1, { timeout: 20_000 });
}

test('sharing & security screen, the usage-limit switch, and panic (runs last: it signs the phone out)', async ({ page }) => {
  await pair(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  const auto = page.getByTestId('auto-continue');
  await expect(auto).toBeChecked();
  await page.getByRole('link', { name: 'Back to projects' }).click();
  await page.getByTestId('sharing-link').click();
  await expect(page.getByRole('heading', { name: 'Sharing & security' })).toBeVisible();
  await expect(page.getByText('Nothing is shared.')).toBeVisible();
  const panic = page.getByTestId('panic');
  await panic.click();
  await expect(panic).toHaveText('Tap again to confirm panic');
  await panic.click();
  // every phone is signed out at the relay: this one ends up locked (it stays paired)
  await expect(page.getByTestId('locked')).toBeVisible({ timeout: 20_000 });
  // still paired: the fingerprint opens it again, back on the screen it was on, with the panic in the alerts
  await page.getByTestId('unlock-passkey').click();
  await expect(page.getByTestId('alerts')).toContainText('signed out every phone', { timeout: 20_000 });
  await page.getByRole('link', { name: 'Back to projects' }).click();
  await expect(page.getByTestId('project-card')).toHaveCount(1, { timeout: 20_000 });
});
