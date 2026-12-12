import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startStack, type Stack } from './stack';

let stack: Stack;
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(async () => { await stack?.stop(); });

test('a plugin adds a form to the phone, creates a project and starts Claude with a first prompt', async ({ page }) => {
  // an example plugin, installed only in this throwaway home
  const dir = join(stack.tmp, 'home', 'plugins', 'notes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ name: 'Notes', actions: [{ id: 'new', label: 'New note', fields: [{ name: 'note', label: 'Note', kind: 'textarea', required: true }] }] }));
  writeFileSync(join(dir, 'index.js'), `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export async function run(action, v, ctx) {
  const folder = join(${JSON.stringify(stack.tmp)}, 'notes', 'first-note');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'NOTES.md'), v.note);
  const id = ctx.startSession(folder, 'Read NOTES.md and summarize it');
  return { text: 'Note saved', projectId: id };
}`);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(stack.pairUrl);
  await page.getByTestId('create-passkey').click();
  await stack.approve();

  await page.getByTestId('plugin-notes-new').click();
  await page.getByTestId('plugin-run').click();                      // empty required field: refused by the agent
  await expect(page.getByTestId('plugin-field-note')).toBeVisible();
  await page.getByTestId('plugin-field-note').fill('water the plants on Friday');
  await page.getByTestId('plugin-run').click();

  await expect(page).toHaveURL(/\/app\/p\//, { timeout: 20000 });
  await expect(page.getByTestId('terminal')).toContainText('Initial prompt: Read NOTES.md and summarize it', { timeout: 20000 });
  expect(readFileSync(join(stack.tmp, 'notes', 'first-note', 'NOTES.md'), 'utf8')).toContain('plants');
  expect(existsSync(join(stack.tmp, 'notes', 'first-note'))).toBe(true);

  // quick replies: tap a chip, it lands in the prompt box
  await page.getByTestId('replies-toggle').click();
  await page.getByRole('button', { name: 'run the tests', exact: true }).click();
  await expect(page.getByTestId('prompt')).toHaveValue('run the tests');
});
