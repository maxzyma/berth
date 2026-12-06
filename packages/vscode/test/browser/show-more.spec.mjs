import { test, expect } from '@playwright/test';
import { serveFixture } from './fixture.mjs';
let server;
test.beforeAll(async () => { server = await serveFixture(); });
test.afterAll(async () => { await server.close(); });

// spec §6, Show more: five rows per group, ten more per activation, reset on collapse.
test('a group shows five sessions; Show more adds ten; collapsing resets it', async ({ page }, info) => {
  await page.goto(`${server.url}/frame?theme=dark&width=300`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('tree')).toBeVisible();
  await frame.locator('body').evaluate(() => {
    const source = window.fixture;
    const group = source.groups[0];
    const plain = { ...group.rows[0], icon: 'idle', badge: '', attention: '', unread: false };
    const rows = Array.from({ length: 23 }, (_, i) => ({ ...plain, name: `s-${i + 1}`, label: `s-${i + 1}` }));
    rows[20] = { ...rows[20], icon: 'waiting', attention: 'waiting', badge: '!' };
    window.sendModel({ ...source, groups: [{ ...group, cwd: '/a', label: 'a', rows }, { ...group, cwd: '/b', label: 'b', rows: rows.slice(0, 2).map((r) => ({ ...r, name: `b-${r.name}` })) }], unmanaged: [] }, false);
  });
  const cards = frame.locator('.row.card[id^="s:s-"]');
  const more = frame.locator('[id="m:/a"]');
  await expect(cards).toHaveCount(5);
  await expect(more).toHaveText(/Show more/);
  await expect(more).toHaveClass(/attention-waiting/);
  await expect(frame.locator('[id="m:/b"]')).toHaveCount(0);
  await page.locator('iframe').screenshot({ path: info.outputPath('show-more.png') });

  await more.click();
  await expect(cards).toHaveCount(15);
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(cards).toHaveCount(23);
  await expect(more).toHaveCount(0);

  const header = frame.locator('[id="g:/a"]');
  await header.click();
  await expect(cards).toHaveCount(0);
  await header.click();
  await expect(cards).toHaveCount(5);
  await expect(more).toBeVisible();
});

test('the flattened top level shows five sessions and Show more', async ({ page }) => {
  await page.goto(`${server.url}/frame?theme=dark&width=300`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('tree')).toBeVisible();
  await expect(frame.locator('.row.card')).toHaveCount(5);
  await frame.getByRole('treeitem', { name: /Show more/ }).click();
  await expect(frame.locator('.row.card')).toHaveCount(14);
});

test('pinned sessions form a section above the folders, name their folder and stay outside the limit', async ({ page }, info) => {
  await page.goto(`${server.url}/frame?theme=dark&width=300`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('tree')).toBeVisible();
  await frame.locator('body').evaluate(() => {
    const source = window.fixture;
    const group = source.groups[0];
    const plain = { ...group.rows[0], icon: 'idle', badge: '', attention: '', unread: false, pinned: false };
    const rows = Array.from({ length: 8 }, (_, i) => ({ ...plain, name: `s-${i + 1}`, label: `s-${i + 1}` }));
    const pinned = [{ ...plain, name: 'pinned', label: 'a-session-with-quite-a-long-name', pinned: true, folder: 'a', reminder: '2026-11-18T13:00:00.000Z' }];
    window.sendModel({ ...source, pinned, groups: [{ ...group, cwd: '/a', label: 'a', rows }], unmanaged: [] }, false);
  });
  await expect(frame.locator('.row').first()).toContainText('Pinned');
  await expect(frame.locator('.row.card').first()).toHaveId('s:pinned');
  await expect(frame.locator('[id="s:pinned"] .folder')).toHaveText('a');
  await expect(frame.locator('[id="s:pinned"] .folder')).toBeVisible();
  await expect(frame.locator('[id="s:pinned"] .codicon-clock')).toBeVisible();
  await expect(frame.locator('.row.card[id^="s:s-"]')).toHaveCount(5);
  await page.locator('iframe').screenshot({ path: info.outputPath('pinned.png') });
  await frame.locator('.row').first().click();
  await expect(frame.locator('[id="s:pinned"]')).toHaveCount(0);
});

test('with several workspace folders a letter tile says which one a group belongs to', async ({ page }, info) => {
  await page.goto(`${server.url}/frame?theme=dark&width=300`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('tree')).toBeVisible();
  await frame.locator('body').evaluate(() => {
    const source = window.fixture;
    const group = { ...source.groups[0], rows: source.groups[0].rows.slice(0, 1), branch: '' };
    const family = (letters, colour, root, name) => ({ letters, colour, root, name });
    window.sendModel({ ...source, pinned: [], unmanaged: [], groups: [
      { ...group, cwd: '/app', label: 'app', place: 'workspace', family: family('Ap', 0, true, 'app') },
      { ...group, cwd: '/art/img', label: 'img', place: 'inside', family: family('Ar', 2, false, 'art') },
      { ...group, cwd: '/art', label: 'art', place: 'root', family: family('Ar', 2, true, 'art') },
      { ...group, cwd: '/app/api', label: 'api', place: 'inside', family: family('Ap', 0, false, 'app') },
      { ...group, cwd: '/else', label: 'else', place: 'outside' }] }, false);
  });
  const tile = (cwd) => frame.locator(`[id="g:${cwd}"] .family-tile`);
  await expect(tile('/app')).toHaveText('Ap');
  await expect(tile('/app/api')).toHaveText('Ap');
  await expect(tile('/art/img')).toHaveText('Ar');
  await expect(tile('/else')).toHaveCount(0);
  await expect(frame.locator('[id="g:/app"] .codicon-home')).toBeVisible();
  await expect(frame.locator('[id="g:/art"] .codicon-root-folder')).toBeVisible();
  await expect(frame.locator('[id="g:/app/api"] .icon')).toHaveCount(0);
  const colour = (cwd) => tile(cwd).evaluate((el) => getComputedStyle(el).borderTopColor);
  expect(await colour('/app/api')).toBe(await colour('/app'));
  expect(await colour('/art/img')).toBe(await colour('/art'));
  expect(await colour('/art')).not.toBe(await colour('/app'));
  await page.locator('iframe').screenshot({ path: info.outputPath('families.png') });
});

test('a session whose hooks stopped reporting shows a warning mark without hovering', async ({ page }, info) => {
  await page.goto(`${server.url}/frame?theme=dark&width=300`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('tree')).toBeVisible();
  await frame.locator('body').evaluate(() => {
    const source = window.fixture;
    const group = source.groups[0];
    const plain = { ...group.rows[0], icon: 'idle', badge: '', attention: '', unread: false, pinned: false };
    const rows = [{ ...plain, name: 'silent', label: 'silent', hooksSilent: true }, { ...plain, name: 'fine', label: 'fine' }, { ...plain, name: 'shared', label: 'shared', sharedWith: ['other'] }];
    window.sendModel({ ...source, groups: [{ ...group, cwd: '/a', label: 'a', rows }], unmanaged: [] }, false);
  });
  const mark = frame.locator('[id="s:silent"] .warn-mark');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute('aria-label', /hooks are not reporting/);
  await expect(frame.locator('[id="s:fine"] .warn-mark')).toHaveCount(0);
  await expect(frame.locator('[id="s:shared"] .warn-mark')).toHaveAttribute('aria-label', /also open in other/);
  await page.locator('iframe').screenshot({ path: info.outputPath('hooks-silent.png') });
});
