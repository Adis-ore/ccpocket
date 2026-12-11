import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startStack, type Stack } from './stack';

let stack: Stack;
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(async () => { await stack?.stop(); });

test('a plugin adds a form to the phone, creates a project and starts Claude with a first prompt', async ({ page }) => {
  // an example plugin, installed only in this throwaway home
  const dir = join(stack.tmp, 'home', 'plugins', 'ideas');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'Idea box', actions: [{ id: 'new', label: 'New idea', fields: [{ name: 'idea', label: 'Idea', kind: 'textarea', required: true }] }] }));
  writeFileSync(join(dir, 'index.js'), `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export async function run(action, v, ctx) {
  const folder = join(${JSON.stringify(stack.tmp)}, 'ideas', 'first-idea');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'IDEA.md'), v.idea);
  const id = ctx.startSession(folder, 'Read IDEA.md and interview me');
  return { text: 'Idea created', projectId: id };
}`);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(stack.pairUrl);
  await page.getByTestId('create-passkey').click();
  await stack.approve();

  await page.getByTestId('plugin-ideas-new').click();
  await page.getByTestId('plugin-run').click();                      // empty required field: refused by the agent
  await expect(page.getByTestId('plugin-field-idea')).toBeVisible();
  await page.getByTestId('plugin-field-idea').fill('an app that tells me when my plants need water');
  await page.getByTestId('plugin-run').click();

  await expect(page).toHaveURL(/\/app\/p\//, { timeout: 20000 });
  await expect(page.getByTestId('terminal')).toContainText('Initial prompt: Read IDEA.md and interview me', { timeout: 20000 });
  expect(readFileSync(join(stack.tmp, 'ideas', 'first-idea', 'IDEA.md'), 'utf8')).toContain('plants');
  expect(existsSync(join(stack.tmp, 'ideas', 'first-idea'))).toBe(true);

  // quick replies: tap a chip, it lands in the prompt box
  await page.getByTestId('replies-toggle').click();
  await page.getByRole('button', { name: 'run the tests', exact: true }).click();
  await expect(page.getByTestId('prompt')).toHaveValue('run the tests');
});
