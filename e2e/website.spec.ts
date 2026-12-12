import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';

let srv: ChildProcess;
const url = 'http://127.0.0.1:4174/';
test.beforeAll(async () => {
  srv = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', '4174', '--strictPort'], { cwd: 'website', stdio: 'ignore' });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('website preview did not start (run: npm run build -w website)');
});
test.afterAll(() => { srv?.kill(); });

const MOVE_MS = 1000; // one screen-to-screen transition (--move in style.css)
const open = async (page: Page, hash = '') => { await page.goto(url + hash); await expect(page.locator('.stage.ready')).toBeAttached(); };
const onScreen = (page: Page, id: string) => expect(page.locator('.scr.on')).toHaveAttribute('id', id);
/** Press a key, then wait until the move (or scene step) has finished and input is accepted again. */
const press = async (page: Page, key: string) => { await page.keyboard.press(key); await page.waitForTimeout(MOVE_MS + 150); };

test('no gradients anywhere in the app or website styles', () => {
  for (const f of ['website/src/style.css', 'packages/web/src/styles.css']) {
    expect(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), f).not.toMatch(/gradient\(/);
  }
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('one screen at a time: nav links, dots, Home/End and deep links', async ({ page }) => {
    await open(page);
    await expect(page.locator('h1')).toContainText('Claude Code, in your pocket.');
    await expect(page.locator('main > .scr')).toHaveCount(7);
    await onScreen(page, 'top');
    expect(await page.evaluate(() => scrollY)).toBe(0); // the page itself never scrolls

    await page.locator('header nav').getByRole('link', { name: 'Install' }).click();
    // a jump paints only the two screens involved, so nothing in between flies past
    await expect(page.locator('.scr.shown')).toHaveCount(2);
    await onScreen(page, 'install');
    await expect(page).toHaveURL(/#install$/);
    await expect(page.locator('.scr.from')).toHaveCount(0, { timeout: 3000 });
    await expect(page.locator('.scr.shown')).toHaveCount(3); // settled: the neighbours are ready for the next move

    await page.locator('.dots').getByRole('button', { name: 'FAQ & contact' }).click();
    await onScreen(page, 'faq');
    await expect(page.getByText('Built by Adis')).toBeVisible();
    await page.waitForTimeout(MOVE_MS + 150);
    await press(page, 'Home'); await onScreen(page, 'top');
    await expect(page).toHaveURL(url);
    await press(page, 'End'); await onScreen(page, 'faq');

    // Changing the hash by hand (typed URL, Back/Forward, a link from elsewhere) moves too, and must not leave the
    // stage scrolled: the browser tries to scroll the waiting #target into view.
    await page.evaluate(() => { location.hash = 'how'; });
    await onScreen(page, 'how');
    await page.waitForTimeout(MOVE_MS + 150);
    expect(await page.evaluate(() => document.querySelector('.scr.on')!.getBoundingClientRect().top)).toBe(0);
    await page.screenshot({ path: 'test-results/screens-hash-how.png' });

    await page.goto('about:blank');
    await open(page, '#security'); // a deep link opens that screen straight away
    await onScreen(page, 'security');
    await expect(page.locator('#top')).toHaveClass(/\bpast\b/);
    await expect(page.locator('#faq')).toHaveClass(/\bfuture\b/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test('parallax: the next screen slides over, the current one sinks back, layers travel at different speeds', async ({ page }) => {
    await open(page);
    await page.screenshot({ path: 'test-results/screens-top.png' });
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(450); // mid-transition
    const mid = await page.evaluate(() => {
      const css = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      return {
        storyTop: document.getElementById('story')!.getBoundingClientRect().top,
        topTransform: css('#top').transform,
        ghost: css('#story .ghost').translate, near: css('#story .near').translate, content: css('#story .content').translate,
      };
    });
    await page.screenshot({ path: 'test-results/move-mid.png' });
    expect(mid.storyTop).toBeGreaterThan(50); expect(mid.storyTop).toBeLessThan(750); // on its way up
    expect(mid.topTransform).not.toBe('none');                                       // the old screen is moving too
    expect(new Set([mid.ghost, mid.near, mid.content]).size).toBe(3);                // three depths, three speeds

    await page.waitForTimeout(MOVE_MS);
    await onScreen(page, 'story');
    const done = await page.evaluate(() => ({
      storyTop: document.getElementById('story')!.getBoundingClientRect().top,
      dim: getComputedStyle(document.getElementById('top')!, '::after').opacity,
      oldTop: document.getElementById('top')!.getBoundingClientRect().top,
      bar: getComputedStyle(document.querySelector('.progress')!).transform,
    }));
    expect(done.storyTop).toBe(0);
    expect(Number(done.dim)).toBeCloseTo(0.75, 2); // sunk back and dimmed
    expect(done.oldTop).toBeLessThan(0);
    expect(done.bar).not.toBe('matrix(0, 0, 0, 1, 0, 0)');
    await page.screenshot({ path: 'test-results/move-done.png' });
  });

  test('features: arrow keys step through all six scenes first, and come back to the last one', async ({ page }) => {
    await open(page, '#features');
    const scenes = ['projects', 'terminal', 'keys', 'git', 'push', 'lock'];
    for (const [k, scene] of scenes.entries()) {
      if (k > 0) await press(page, 'ArrowDown');
      await onScreen(page, 'features');
      await expect(page.locator('#features .scene.on')).toHaveAttribute('data-scene', scene);
      await page.screenshot({ path: `test-results/screens-features-${scene}.png` });
    }
    await press(page, 'ArrowDown'); await onScreen(page, 'how');
    await page.screenshot({ path: 'test-results/screens-how.png' });
    await press(page, 'ArrowUp'); await onScreen(page, 'features');
    await expect(page.locator('#features .scene.on')).toHaveAttribute('data-scene', 'lock');
    await page.getByRole('tab', { name: 'Git from your phone' }).click();
    await expect(page.locator('#features .scene.on')).toHaveAttribute('data-scene', 'git');
    await expect(page.locator('#features .feature.on h3')).toHaveText('Git from your phone');
  });

  test('install: five steps, tabs, then privacy and contact', async ({ page }) => {
    await open(page, '#install');
    await expect(page.locator('.istep')).toHaveCount(5);
    await expect(page.locator('.istep.on h3')).toHaveText('Get the requirements');
    await press(page, 'ArrowDown');
    await expect(page.locator('.istep.on h3')).toHaveText('Install ccpocket');
    await expect(page.locator('.istep.on pre code')).toContainText('git clone');
    await page.getByRole('tab', { name: /npm/ }).click();
    await expect(page.locator('.istep.on pre code')).toContainText('npx ccpocket@latest init');
    await page.screenshot({ path: 'test-results/screens-install.png' });
    await press(page, 'ArrowDown'); await press(page, 'ArrowDown');
    await expect(page.locator('.istep.on h3')).toHaveText('Pair your phone');
    await press(page, 'ArrowDown'); await press(page, 'ArrowDown');
    await onScreen(page, 'security'); await page.screenshot({ path: 'test-results/screens-security.png' });
    await press(page, 'ArrowDown'); await onScreen(page, 'faq');
    for (const [name, href] of [['GitHub', 'github.com/Adis-ore'], ['X', 'x.com/adisdtechie'], ['LinkedIn', 'linkedin.com/in/']]) {
      await expect(page.locator('#faq .socials a', { hasText: name }).first()).toHaveAttribute('href', new RegExp(href.replace(/\./g, '\\.')));
    }
    await page.screenshot({ path: 'test-results/screens-faq.png' });
  });

  test('wheel: one flick moves exactly one screen, even when its inertia outlasts the transition', async ({ page }) => {
    await open(page);
    // A trackpad flick: an event every 16 ms with decaying deltas, ~1.5 s long. Dispatched in the page so the timing is
    // real (driving it through the test harness adds 100+ ms per event, which is not what a trackpad does).
    const flick = (dir: 1 | -1) => page.evaluate(async (dir) => {
      const target = document.querySelector('.scr.on .content')!;
      for (let n = 0; n < 90; n++) {
        target.dispatchEvent(new WheelEvent('wheel', { deltaY: dir * Math.max(1, 90 * 0.95 ** n), bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 16));
      }
    }, dir);
    await flick(1);
    await page.waitForTimeout(400);
    await onScreen(page, 'story');
    await flick(1); await page.waitForTimeout(400); await onScreen(page, 'features');
    await flick(-1); await page.waitForTimeout(400); await onScreen(page, 'story');
    // a real mouse-wheel notch reaches the handler and moves one screen too
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(MOVE_MS + 300);
    await onScreen(page, 'features');
  });

  test('reduced motion: screens change straight away', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(100);
    await onScreen(page, 'story');
    expect(await page.evaluate(() => document.getElementById('story')!.getBoundingClientRect().top)).toBe(0);
  });
});

/** A real touch swipe through the DevTools protocol (vertical, from y0 to y1). */
async function swipe(page: Page, y0: number, y1: number) {
  const cdp = await page.context().newCDPSession(page);
  const x = 200;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
  for (let s = 1; s <= 6; s++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + ((y1 - y0) * s) / 6 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(MOVE_MS + 300);
}

test('phone: a swipe moves one screen either way', async ({ page }) => {
  await open(page);
  await swipe(page, 650, 300); await onScreen(page, 'story');
  await swipe(page, 300, 650); await onScreen(page, 'top');
});

test('phone layout: every screen fits without sideways scroll', async ({ page }) => {
  await open(page);
  for (const id of ['top', 'story', 'features', 'how', 'install', 'security', 'faq']) {
    if (id !== 'top') { await page.evaluate((h) => { location.hash = h; }, id); await page.waitForTimeout(MOVE_MS + 300); }
    await onScreen(page, id);
    const fit = await page.evaluate(() => {
      const c = document.querySelector<HTMLElement>('.scr.on .content')!;
      return {
        inner: c.scrollWidth <= c.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth,
        top: document.querySelector('.scr.on')!.getBoundingClientRect().top, // the screen really is the one in view
      };
    });
    expect(fit, id).toEqual({ inner: true, page: true, top: 0 });
    await page.screenshot({ path: `test-results/phone-${id}.png` });
  }
});
