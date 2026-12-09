import { expect, test } from '@playwright/test';
import { startStack, type Stack } from './stack';

let stack: Stack;
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(async () => { await stack?.stop(); });

test('a stranger can read the landing page and get the install command', async ({ page }) => {
  await page.goto(stack.origin + '/');
  await expect(page.getByTestId('landing')).toBeVisible();
  await expect(page.getByTestId('install-cmd')).toHaveText('npx ccpocket@latest init');
  await expect(page.getByTestId('privacy')).toContainText('End-to-end encrypted');
  await expect(page.getByTestId('privacy')).toContainText('project names');
  // phone layout: no horizontal scrolling
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // installable: manifest + icons are served
  const m = await (await page.request.get(stack.origin + '/manifest.webmanifest')).json();
  expect(m.display).toBe('standalone'); expect(m.icons.length).toBeGreaterThanOrEqual(3);
  // an unknown route falls back to the app shell
  await page.goto(stack.origin + '/nope'); await expect(page.getByTestId('landing')).toBeVisible();
});
