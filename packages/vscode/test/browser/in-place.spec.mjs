import { test, expect } from '@playwright/test';
import { serveFixture } from './fixture.mjs';

let server;
test.beforeAll(async () => { server = await serveFixture(); });
test.afterAll(async () => { await server.close(); });

const send = (f, data) => f.locator('body').evaluate((_, data) => window.dispatchEvent(new MessageEvent('message', { data })), data);
const posted = (f, type) => f.locator('body').evaluate((_, type) => messages.filter(m => m.type === type), type);
async function open(page, grouped = false) {
  await page.goto(`${server.url}/frame?width=300`);
  const f = page.frameLocator('iframe');
  await expect(f.getByRole('tree')).toBeVisible();
  if (grouped) await f.locator('body').evaluate(() => sendModel(fixture, false));
  return f;
}

test('rename is edited in the row: double-click, refusal while typing, Enter applies, a refresh keeps the text', async ({ page }) => {
  const f = await open(page);
  await f.locator('[id="s:03-session"]').dblclick();
  const field = f.locator('input.rename');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('03-session');
  await field.fill('bad:name');
  expect((await posted(f, 'validateName')).at(-1).value).toBe('bad:name');
  await send(f, { type: 'nameProblem', value: 'bad:name', problem: 'Colons are refused.' });
  await expect(f.getByRole('alert')).toHaveText('Colons are refused.');
  await page.keyboard.press('Enter');
  expect(await posted(f, 'rename')).toEqual([]);
  await field.fill('renamed');
  await send(f, { type: 'nameProblem', value: 'renamed', problem: '' });
  await f.locator('body').evaluate(() => sendModel());
  await expect(field).toHaveValue('renamed');
  await expect(field).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await posted(f, 'rename')).toEqual([{ type: 'rename', session: '03-session', to: 'renamed' }]);
  await expect(field).toHaveCount(0);
  await expect(f.locator('[id="s:03-session"]')).toBeFocused();
});

test('rename: Escape cancels, composition Enter does not apply, F2 starts, a refused rename reopens with the reason', async ({ page }) => {
  const f = await open(page);
  const row = f.locator('[id="s:03-session"]');
  await row.focus();
  await page.keyboard.press('F2');
  const field = f.locator('input.rename');
  await field.fill('other');
  await field.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })));
  await expect(field).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(row).toBeFocused();
  expect(await posted(f, 'rename')).toEqual([]);
  expect(await posted(f, 'show')).toEqual([]);
  await send(f, { type: 'rename', session: '03-session', value: 'taken', problem: 'Session taken already exists.' });
  await expect(f.locator('input.rename')).toHaveValue('taken');
  await expect(f.getByRole('alert')).toHaveText('Session taken already exists.');
});

test('a refresh that reorders rows leaves the rename field open, focused and with its text; a press outside applies it', async ({ page }) => {
  const f = await open(page);
  await f.locator('[id="s:03-session"]').dblclick();
  const field = f.locator('input.rename');
  await field.fill('kept');
  for (const reversed of [true, false, true]) {
    await f.locator('body').evaluate((_, reversed) => { const m = structuredClone(fixture); if (reversed) m.groups[0].rows = m.groups[0].rows.toReversed(); sendModel(m); }, reversed);
    await f.locator('body').evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
    await expect(field).toHaveValue('kept');
    await expect(field).toBeFocused();
  }
  expect(await posted(f, 'rename')).toEqual([]);
  await f.getByRole('searchbox').click();
  expect(await posted(f, 'rename')).toEqual([{ type: 'rename', session: '03-session', to: 'kept' }]);
});

test('an offer sits under its row, is not focused, and reports its action', async ({ page }) => {
  const f = await open(page);
  await f.locator('[id="s:03-session"]').focus();
  await send(f, { type: 'offer', session: '03-session', text: 'Type the command?', action: 'Type Command' });
  const button = f.locator('[id="s:03-session"]').getByRole('button', { name: 'Type Command' });
  await expect(button).toBeVisible();
  await expect(f.locator('[id="s:03-session"]')).toBeFocused();
  await button.click();
  expect(await posted(f, 'acceptOffer')).toEqual([{ type: 'acceptOffer', session: '03-session' }]);
  expect(await posted(f, 'show')).toEqual([]);
  await expect(button).toHaveCount(0);
});

test('the agents for a new session are listed at the group, chosen by keyboard, closed by Escape', async ({ page }) => {
  const f = await open(page, true);
  const agents = [{ id: 'claude', label: 'Claude Code', description: 'claude' }, { id: 'codex', label: 'Codex CLI', description: 'codex' }];
  await send(f, { type: 'pickAgent', cwd: '/workspace/product', agents });
  await expect(f.locator('#agent-menu-0')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(f.locator('.agent-menu')).toHaveCount(0);
  await expect(f.locator('[id="g:/workspace/product"]')).toBeFocused();
  await send(f, { type: 'pickAgent', cwd: '/workspace/product', agents });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  expect(await posted(f, 'newIn')).toEqual([{ type: 'newIn', cwd: '/workspace/product', agent: 'codex' }]);
  await expect(f.locator('.agent-menu')).toHaveCount(0);
});

test('the filter shows every match past Show more and Escape clears it', async ({ page }) => {
  const f = await open(page);
  const filter = f.getByRole('searchbox', { name: 'Filter sessions' });
  await filter.fill('14-session');
  await expect(f.locator('.card')).toHaveCount(1);
  await expect(f.locator('[id="s:14-session"]')).toBeVisible();
  await filter.fill('no such session');
  await expect(f.getByRole('status')).toHaveText('No sessions match.');
  await page.keyboard.press('Escape');
  await expect(filter).toHaveValue('');
  await expect(f.locator('[id="s:01-session"]')).toBeVisible();
});

test('readiness findings open in the details of their row with their repair action', async ({ page }) => {
  const f = await open(page);
  await f.locator('body').evaluate(() => {
    const model = structuredClone(variants.stopped);
    model.groups[0].rows[0].hover.splice(1, 0, { icon: 'tools', text: 'Agent profile unknown. Choose the profile.', recoveryAction: { session: '03-session', action: 'profile' } });
    sendModel(model);
  });
  await send(f, { type: 'openDetails', session: '03-session' });
  const dialog = f.getByRole('dialog');
  await expect(dialog).toContainText('Agent profile unknown');
  await expect(f.locator('.hover-content')).toBeFocused();
  await dialog.getByRole('button', { name: 'Choose Profile…' }).click();
  expect(await posted(f, 'recoveryAction')).toEqual([{ type: 'recoveryAction', session: '03-session', action: 'profile' }]);
});
