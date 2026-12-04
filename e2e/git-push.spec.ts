import { selectWorkspaceView } from './workspace-navigation';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { CheckoutsResponse, GitWorkingTree, PublicSession } from '../src/shared/types';

async function openChanges(page: Page, request: APIRequestContext) {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const checkout = checkouts.find(item => item.name === 'alpha')!;
  const { project } = await (await request.post('/api/projects', { data: {
    name: `Push ${Date.now()}`, checkoutIds: [checkout.id],
  } })).json();
  const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json() as { session: PublicSession };
  await page.goto(`/?session=${session.id}`);
  await page.getByRole('navigation', { name: 'Views', exact: true }).getByRole('button', { name: /^Repository/ }).click();
  return { checkout, session };
}

const mockStatus = (page: Page, tree: () => Partial<GitWorkingTree>) => page.route('**/api/repository/status?*', route => route.fulfill({ json: {
  tree: { isRepository: true, branch: 'feature/thing', files: [], ...tree() },
} }));
const toast = (page: Page, text: string | RegExp) => page.getByRole('region', { name: 'Notifications' }).locator('.toast').filter({ hasText: text });

for (const theme of ['light', 'dark']) {
  test(`pushes commits, shows progress, and leaves nothing to do: ${theme}`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(value => localStorage.setItem('code-ai:theme', value), theme);
    let pushed = false;
    await mockStatus(page, () => pushed ? { upstream: 'origin/feature/thing' } : { upstream: 'origin/feature/thing', pushTarget: 'origin/feature/thing', ahead: 2 });
    let finish!: () => void;
    const finishing = new Promise<void>(resolve => { finish = resolve; });
    let body: unknown;
    await page.route('**/api/repository/push', async route => {
      body = route.request().postDataJSON();
      await finishing;
      pushed = true;
      await route.fulfill({ json: { target: 'origin/feature/thing' } });
    });
    const { checkout, session } = await openChanges(page, request);
    const button = page.getByRole('button', { name: 'Push 2 commits to origin/feature/thing', exact: true });
    await expect(button).toHaveText('Push');
    await page.screenshot({ path: testInfo.outputPath('push-offered.png'), animations: 'disabled' });
    await button.click();
    await expect(button).toBeDisabled();
    await expect(button).toHaveText('Pushing…');
    finish();
    await expect(toast(page, 'Pushed to origin/feature/thing.')).toHaveAttribute('data-tone', 'success');
    await expect(button).toBeHidden();
    expect(body).toEqual({ checkoutId: checkout.id, target: 'origin/feature/thing',
      sessionScope: { sessionId: session.id, primaryCheckoutId: checkout.id } });
  });
}

test('publishes a branch without an upstream', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockStatus(page, () => ({ pushTarget: 'origin/feature/thing', publishes: true }));
  await page.route('**/api/repository/push', route => route.fulfill({ json: { target: 'origin/feature/thing' } }));
  await openChanges(page, request);
  const button = page.getByRole('button', { name: 'Publish this branch to origin/feature/thing', exact: true });
  await expect(button).toHaveText('Publish');
  await button.click();
  await expect(toast(page, 'Pushed to origin/feature/thing.')).toBeVisible();
});

test('does not describe a different push remote with the fetch upstream count', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockStatus(page, () => ({ upstream: 'origin/feature/thing', pushTarget: 'fork/feature/thing', ahead: 2 }));
  await openChanges(page, request);
  await expect(page.getByRole('button', { name: 'Push to fork/feature/thing', exact: true })).toBeVisible();
  await expect(page.locator('.git-branch-summary')).toContainText('↑2');
});

for (const [label, tree] of [
  ['up to date', { upstream: 'origin/feature/thing' }],
  ['local only', {}],
  ['ahead with no destination', { upstream: 'origin/feature/thing', ahead: 1 }],
] as const) {
  test(`offers nothing when ${label}`, async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockStatus(page, () => tree);
    await openChanges(page, request);
    await expect(page.locator('.git-branch-summary')).toContainText('feature/thing');
    await expect(page.locator('.git-branch-summary').getByRole('button', { name: /^(Push|Publish) / })).toHaveCount(0);
  });
}

test('keeps a refusal on screen, refreshes status, and allows a retry', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockStatus(page, () => ({ upstream: 'origin/feature/thing', pushTarget: 'origin/feature/thing', ahead: 1 }));
  let statusReads = 0;
  page.on('request', sent => { if (sent.url().includes('/api/repository/status')) statusReads += 1; });
  await page.route('**/api/repository/push', route => route.fulfill({
    status: 409, json: { error: 'The remote has commits this branch lacks. Pull them first, then push again.' },
  }));
  await openChanges(page, request);
  const button = page.getByRole('button', { name: 'Push 1 commit to origin/feature/thing', exact: true });
  await expect(button).toBeVisible();
  const before = statusReads;
  await button.click();
  await expect(toast(page, 'Pull them first')).toHaveAttribute('data-tone', 'error');
  await expect(button).toBeEnabled();
  await expect.poll(() => statusReads).toBeGreaterThan(before);
});

test('allows selecting and copying a push error from its notification', async ({ page, request, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockStatus(page, () => ({ upstream: 'origin/feature/thing', pushTarget: 'origin/feature/thing', ahead: 1 }));
  const error = 'Host key verification failed.\nVerify the SSH host key before pushing again.';
  await page.route('**/api/repository/push', route => route.fulfill({ status: 409, json: { error } }));
  await openChanges(page, request);
  await page.getByRole('button', { name: 'Push 1 commit to origin/feature/thing', exact: true }).click();
  const notification = toast(page, 'Host key verification failed.');
  const message = notification.getByText('Host key verification failed.', { exact: false });
  await message.click({ button: 'right', position: { x: 12, y: 6 } });
  expect(await page.evaluate(() => window.getSelection()?.toString())).not.toBe(error);

  const selectedText = 'Host key';
  const drag = await message.evaluate((element, length) => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 0);
    range.setEnd(element.firstChild!, length);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { left: x, right: x + width, middle: y + height / 2 };
  }, selectedText.length);
  await page.mouse.click(drag.left + 1, drag.middle);
  await page.mouse.down();
  await page.mouse.move(drag.right - 1, drag.middle, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(selectedText);

  await page.evaluate(() => {
    window.addEventListener('contextmenu', event => {
      document.body.dataset.nativeContextMenu = String(!event.defaultPrevented);
    }, { once: true });
  });
  await page.mouse.click((drag.left + drag.right) / 2, drag.middle, { button: 'right' });
  await expect(page.locator('body')).toHaveAttribute('data-native-context-menu', 'true');
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(selectedText);

  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(selectedText);
  const copy = notification.getByRole('button', { name: 'Copy notification' });
  await copy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(error);
  await expect(notification.getByText('Copied', { exact: true })).toBeVisible();
  await notification.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(notification).toBeHidden();
});

test('fits a phone beside a long branch name', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('code-ai:theme', 'dark'));
  await mockStatus(page, () => ({ branch: 'feature/a-really-long-branch-name-that-cannot-fit', upstream: 'origin/x', pushTarget: 'origin/x', ahead: 12, behind: 3 }));
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const { project } = await (await request.post('/api/projects', { data: { name: `Push phone ${Date.now()}`, checkoutIds: [checkouts.find(item => item.name === 'alpha')!.id] } })).json();
  const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json() as { session: PublicSession };
  await page.goto(`/?session=${session.id}`);
  await selectWorkspaceView(page, /^Repository/);
  const summary = page.locator('.git-branch-summary');
  const button = summary.getByRole('button', { name: /^Push 12 commits/ });
  await expect(button).toBeVisible();
  const [outer, inner] = await Promise.all([summary.boundingBox(), button.boundingBox()]);
  expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width);
  expect(inner!.height).toBeGreaterThanOrEqual(30);
  await page.screenshot({ path: testInfo.outputPath('push-phone.png'), animations: 'disabled' });
});

test('the real route refuses another origin and reports the real checkout', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { checkout } = await openChanges(page, request);
  const refused = await request.post('/api/repository/push', {
    headers: { Origin: 'https://attacker.example' }, data: { checkoutId: checkout.id, target: 'origin/main' },
  });
  expect(refused.status()).toBe(403);
  // alpha is not a repository, so the same-origin request reaches the gate and stops there.
  const reached = await page.evaluate(async id => {
    const response = await fetch('/api/repository/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checkoutId: id, target: 'origin/main' }) });
    return { status: response.status, body: await response.json() };
  }, checkout.id);
  expect(reached.status).toBe(409);
  expect(reached.body.error).toMatch(/Git configuration|another Git operation/);
});
