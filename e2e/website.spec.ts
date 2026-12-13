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

/** Opens the site and collects script errors, so every test also proves the page runs cleanly. */
async function open(page: Page, hash = '') {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + hash);
  await expect(page.locator('.rig[data-scene]')).toBeAttached();
  return errors;
}
const scrollTop = (page: Page) => page.evaluate(() => scrollY);
const scene = (page: Page) => page.locator('.rig').getAttribute('data-scene');
const rigTransform = (page: Page) => page.locator('.rig').evaluate((el) => (el as HTMLElement).style.transform);
const shows = (page: Page, side: 'front' | 'back') => page.locator(`.face.${side}`).evaluate((el) => getComputedStyle(el).visibility === 'visible');
const centreX = (page: Page, sel: string) => page.locator(sel).evaluate((el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; });
/** Scrolls straight to the point where a section sits in the middle of the window (where the phone's pose is exact). */
const centre = (page: Page, id: string) => page.evaluate((id) => {
  const r = document.getElementById(id)!.getBoundingClientRect();
  scrollTo(0, scrollY + r.top + r.height / 2 - innerHeight / 2);
}, id);
/** Whether the page's wheel handler took over a wheel event (smooth scrolling) or left it to the browser. */
const wheelTaken = (page: Page) => page.evaluate(() => {
  const e = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
  document.body.dispatchEvent(e);
  return e.defaultPrevented;
});

test('no gradients anywhere in the app or website styles', () => {
  for (const f of ['website/src/style.css', 'packages/web/src/styles.css', 'packages/web/src/guest/guest.css']) {
    expect(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), f).not.toMatch(/gradient\(/);
  }
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('one long page: the wheel eases, and the 3D phone turns and changes screen as you scroll', async ({ page }) => {
    const errors = await open(page);
    await expect(page.locator('h1')).toContainText('Claude Code');
    expect(await scene(page)).toBe('push');
    await page.waitForTimeout(2100); // the phone's entrance has settled
    const resting = await rigTransform(page);

    // record the scroll position every frame while one big wheel step plays out: it must ease through many
    // in-between positions (not jump) and land exactly on the target
    await page.mouse.move(640, 400);
    const trail = page.evaluate(() => new Promise<number[]>((done) => {
      const ys: number[] = [], t0 = performance.now();
      const frame = () => { ys.push(scrollY); if (performance.now() - t0 < 1800) requestAnimationFrame(frame); else done(ys); };
      requestAnimationFrame(frame);
    }));
    await page.mouse.wheel(0, 1200);
    const ys = await trail;
    expect(new Set(ys.filter((y) => y > 0 && y < 1200)).size).toBeGreaterThan(6);
    expect(ys.every((y, i) => i === 0 || y >= ys[i - 1]!)).toBe(true); // never overshoots and comes back
    await expect.poll(() => scrollTop(page), { timeout: 5000 }).toBe(1200);
    expect(await rigTransform(page)).not.toBe(resting);
    expect(await wheelTaken(page)).toBe(true); // (this nudges the page 100 px further; the checks below jump anyway)

    // each feature has its own screen, and the phone sits on the other half of the window from the text
    for (const [k, want] of ['projects', 'terminal', 'keys', 'git', 'push', 'lock', 'share', 'limit'].entries()) {
      const id = k === 0 ? 'features' : `feature-${k + 1}`;
      await centre(page, id);
      await expect.poll(() => scene(page)).toBe(want);
      const phone = await centreX(page, '.face.front'), text = await centreX(page, `#${id} .txt`);
      expect(Math.sign(phone - 640), id).toBe(-Math.sign(text - 640));
    }
    await page.screenshot({ path: 'test-results/site-feature-6.png' });

    // How it works: the phone has turned around and shows its back; Security: the front again
    await centre(page, 'how');
    await expect.poll(() => shows(page, 'back')).toBe(true);
    expect(await shows(page, 'front')).toBe(false);
    await page.screenshot({ path: 'test-results/site-how.png' });
    await centre(page, 'security');
    await expect.poll(() => shows(page, 'front')).toBe(true);
    expect(await shows(page, 'back')).toBe(false);
    expect(errors).toEqual([]);
  });

  test('links and dots glide to a section, keep the address bar and chapter in sync, and the header steps aside', async ({ page }) => {
    const errors = await open(page);
    await page.locator('.nav .links').getByRole('link', { name: 'Install' }).click();
    await expect(page).toHaveURL(/#install$/);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
    const installTop = await page.evaluate(() => document.getElementById('install')!.offsetTop);
    expect(await scrollTop(page)).toBeLessThan(installTop - 50); // on its way: a glide, not a jump
    await expect.poll(() => page.evaluate(() => Math.round(document.getElementById('install')!.getBoundingClientRect().top)), { timeout: 5000 }).toBe(0);
    await expect(page.locator('.dots [data-dot="install"]')).toHaveClass(/\bon\b/);
    await expect(page.locator('.links [data-nav="install"]')).toHaveAttribute('aria-current', 'location');
    await expect(page.locator('.nav')).toHaveClass(/\btuck\b/); // reading downwards: the header is out of the way
    await page.evaluate(() => scrollBy(0, -300));
    await expect(page.locator('.nav')).not.toHaveClass(/\btuck\b/); // and it comes back on the way up

    await page.locator('.dots [data-dot="faq"]').click();
    await expect(page).toHaveURL(/#faq$/);
    await expect(page.getByText('Built by Adis')).toBeInViewport({ timeout: 5000 });
    await page.locator('.dots [data-dot="top"]').click();
    await expect.poll(() => scrollTop(page), { timeout: 5000 }).toBe(0);
    await expect(page).toHaveURL(url);
    expect(errors).toEqual([]);
  });

  test('deep links open at their section', async ({ page }) => {
    await open(page, '#faq');
    await expect(page.getByText('Built by Adis')).toBeInViewport();
    expect(await scrollTop(page)).toBeGreaterThan(3000);
    await page.locator('summary', { hasText: 'Does it cost anything?' }).click();
    await expect(page.getByText('It runs on your PC and uses free Tailscale')).toBeVisible();
  });

  test('install: tabs, code blocks and copy buttons', async ({ page }) => {
    await open(page, '#install');
    await page.getByRole('tab', { name: /npm/ }).click();
    await expect(page.locator('#install pre').first()).toContainText('npx ccpocket@latest init');
    await page.getByRole('tab', { name: 'From source' }).click();
    await expect(page.locator('#install pre').first()).toContainText('git clone');
    await page.getByRole('button', { name: 'Copy install command' }).click();
    await expect(page.locator('#install .note')).toContainText(/cop/i); // copied, or how to copy by hand
    await expect(page.locator('#install .cp')).toHaveCount(2);
  });

  test('reduced motion: the browser scrolls natively and text is shown straight away', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    expect(await wheelTaken(page)).toBe(false);
    await expect.poll(() => page.locator('.stage').evaluate((el) => (el as HTMLElement).style.opacity)).toBe('1');
    await expect(page.locator('#day .lbl')).toHaveCSS('opacity', '1');
    await centre(page, 'feature-3');
    await expect.poll(() => scene(page)).toBe('keys');
  });
});

test('phone: no sideways scrolling, the 3D phone stays in the upper half, cards pass over it', async ({ page }) => {
  const errors = await open(page);
  const width = page.viewportSize()!.width, height = page.viewportSize()!.height;
  await page.waitForTimeout(2100);
  await page.screenshot({ path: 'test-results/site-phone-top.png' });
  for (const id of ['top', 'day', 'features', 'feature-4', 'privacy', 'how', 'security', 'install', 'faq']) {
    await centre(page, id);
    await page.waitForTimeout(80);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), id).toBeLessThanOrEqual(width);
  }
  await centre(page, 'feature-2');
  await expect.poll(() => scene(page)).toBe('terminal');
  const box = (await page.locator('.face.front').boundingBox())!;
  expect(box.y + box.height / 2).toBeLessThan(height / 2);
  expect(box.x).toBeGreaterThanOrEqual(-box.width * .1);
  expect(box.x + box.width).toBeLessThanOrEqual(width + box.width * .1);
  await page.waitForTimeout(1300);
  await page.screenshot({ path: 'test-results/site-phone-feature-2.png' });
  expect(errors).toEqual([]);
});
