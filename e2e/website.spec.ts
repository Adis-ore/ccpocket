import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';

let srv: ChildProcess;
const url = 'http://127.0.0.1:4174/';
test.beforeAll(async () => {
  srv = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', '4174', '--strictPort'], { cwd: 'website', stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('website preview did not start (run: npm run build -w website)');
});
test.afterAll(() => { srv?.kill(); });

test('website renders, tabs switch, no horizontal scroll on phone', async ({ page }) => {
  await page.goto(url);
  await expect(page.locator('h1')).toContainText('in your pocket');
  await expect(page.locator('.steps > li')).toHaveCount(5);
  await expect(page.locator('pre code').first()).toContainText('git clone');
  await page.getByRole('tab', { name: /npm/ }).click();
  await expect(page.locator('pre code').first()).toContainText('npx ccpocket@latest init');
  await page.getByRole('button', { name: 'Copy install command' }).click();
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/website-phone.png' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/website-desktop.png' });
});
