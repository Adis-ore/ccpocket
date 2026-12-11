import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';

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

test('no gradients anywhere in the app or website styles', () => {
  for (const f of ['website/src/style.css', 'packages/web/src/styles.css']) {
    expect(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), f).not.toMatch(/gradient\(/);
  }
});

test('website sections and background animate in', async ({ page }) => {
  await page.goto(url);
  await expect(page.locator('.bg .blob')).toHaveCount(3);
  await page.locator('#install h2').scrollIntoViewIfNeeded();
  await expect(page.locator('#install .reveal').first()).toHaveClass(/\bin\b/);
  await page.setViewportSize({ width: 1280, height: 800 }); await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/site-desktop.png' });
  await page.setViewportSize({ width: 412, height: 915 });
  for (const [name, sel] of [['hero', 'body'], ['features', '#features'], ['how', '#how'], ['install', '#install'], ['contact', '#contact']] as const) {
    await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(900);
    await page.screenshot({ path: `test-results/site-${name}.png` });
  }
});

test('parallax: layers move at different speeds and the progress bar fills', async ({ page }) => {
  await page.goto(url);
  await page.waitForTimeout(400);
  const t = (sel: string) => page.locator(sel).first().evaluate((e) => getComputedStyle(e).translate);
  const before = { b1: await t('.b1'), b2: await t('.b2'), phone: await t('.phone') };
  await page.mouse.wheel(0, 900); await page.waitForTimeout(500);
  const after = { b1: await t('.b1'), b2: await t('.b2'), phone: await t('.phone') };
  expect(after.b1).not.toBe(before.b1);
  expect(after.b2).not.toBe(after.b1);       // different depth, different offset
  expect(after.phone).not.toBe(before.phone);
  const bar = await page.locator('.progress').evaluate((e) => getComputedStyle(e).transform);
  expect(bar).not.toBe('matrix(0, 0, 0, 1, 0, 0)');
});
