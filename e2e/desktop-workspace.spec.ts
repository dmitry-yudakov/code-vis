import { startWithMessage } from './first-message';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { CheckoutsResponse, PublicSession } from '../src/shared/types';

async function openWorkspace(page: Page, request: APIRequestContext, withSession = true) {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const { project } = await (await request.post('/api/projects', { data: {
    name: `Workspace design ${Date.now()}`, checkoutIds: [checkouts.find(item => item.name === 'alpha')!.id],
  } })).json();
  let session: PublicSession | undefined;
  if (withSession) {
    const response = await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } });
    expect(response.status()).toBe(201);
    session = (await response.json()).session;
  }
  if (session) await page.goto(`/?session=${session.id}`);
  else await page.goto(`/?project=${project.id}`);
  return session;
}

for (const appearance of ['light', 'dark']) {
  test(`inset panes keep aligned frames, minimum widths and reachable gutters: ${appearance}`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), appearance);
    await openWorkspace(page, request);
    const input = page.getByRole('textbox', { name: 'Instruction', exact: true });
    await input.fill('Keep my draft through pane layout changes');
    const canvasToggle = page.getByRole('button', { name: 'Canvas', exact: true });
    await expect(canvasToggle).toHaveAttribute('aria-pressed', 'false');
    await canvasToggle.click();
    const changes = page.getByRole('navigation', { name: 'Views', exact: true }).getByRole('button', { name: /^Repository/ });
    await changes.click();
    const repository = page.getByRole('complementary', { name: 'Repository', exact: true });
    const canvas = page.locator('.canvas-workspace');
    const conversation = page.getByRole('complementary', { name: 'Conversation', exact: true });
    for (const width of [1440, 1008]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-2/);
      if (width === 1008) {
        await expect(repository).toHaveCSS('width', '268px');
        await expect(conversation).toHaveCSS('width', '320px');
        await expect(canvas).toHaveCSS('width', '360px');
      }
      const frames = await Promise.all([repository.boundingBox(), canvas.boundingBox(), conversation.boundingBox()]);
      const navigation = page.getByRole('navigation', { name: 'Views', exact: true });
      await expect(navigation).toHaveCSS('border-radius', '8px');
      const rail = (await navigation.boundingBox())!;
      expect(rail.x).toBe(4);
      expect(frames[0]!.x - rail.x - rail.width).toBe(4);
      expect(rail.y).toBe(frames[0]!.y);
      expect(rail.y + rail.height).toBe(frames[0]!.y + frames[0]!.height);
      for (const [index, pane] of [repository, canvas, conversation].entries()) {
        await expect(pane).toHaveCSS('border-radius', '8px');
        await expect(pane).toHaveCSS('box-shadow', 'none');
        expect(frames[index]!.y).toBe(52);
        expect(frames[index]!.y + frames[index]!.height).toBe(896);
        expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
      expect(frames[1]!.x - frames[0]!.x - frames[0]!.width).toBe(4);
      expect(frames[2]!.x - frames[1]!.x - frames[1]!.width).toBe(4);
      expect(frames[2]!.x + frames[2]!.width).toBe(width - 4);
      for (const panel of ['repository', 'conversation']) {
        const handle = page.getByRole('separator', { name: `Resize ${panel} panel` });
        const box = (await handle.boundingBox())!;
        const edge = panel === 'repository' ? frames[0]!.x + frames[0]!.width : frames[1]!.x + frames[1]!.width;
        expect(box.x + box.width / 2).toBe(edge + 2);
        expect(await handle.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === node;
        })).toBe(true);
      }
      await page.screenshot({ path: testInfo.outputPath(`three-panes-${width}.png`), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await canvasToggle.click();
    await expect(canvas).toBeHidden();
    await expect(repository).toBeVisible();
    await changes.click();
    await expect(conversation).toHaveCSS('width', '1388px');
    await expect(input).toHaveValue('Keep my draft through pane layout changes');
    await page.screenshot({ path: testInfo.outputPath('expanded-conversation.png'), animations: 'disabled' });
    await page.reload();
    await expect(canvas).toBeHidden();
    await expect(conversation).toHaveCSS('width', '1388px');
    await canvasToggle.click();
    await page.setViewportSize({ width: 740, height: 900 });
    await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-1/);
    await expect(conversation).toHaveCSS('width', '324px');
    await expect(canvas).toHaveCSS('width', '360px');
    for (const width of [739, 736, 728]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-0/);
      await expect(page.locator('.conversation-region')).toHaveCSS('position', 'relative');
      await expect(conversation).toHaveCSS('width', `${width}px`);
    }
    await page.screenshot({ path: testInfo.outputPath('narrow-conversation.png'), animations: 'disabled' });
  });

  test(`tabbed file review fits beside Repository, canvas and conversation: ${appearance}`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1560, height: 900 });
    await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), appearance);
    await page.route('**/api/repository/status?*', route => route.fulfill({ json: { tree: {
      isRepository: true, branch: 'feature/inset-panes',
      files: [{ path: 'example.ts', status: 'modified', staged: false, unstaged: true }],
    } } }));
    await page.route('**/api/repository/diff?*', route => route.fulfill({ json: {
      diff: { path: 'example.ts', unstaged: '@@ -1 +1 @@\n-old value\n+new value' },
    } }));
    await openWorkspace(page, request);
    const canvasToggle = page.getByRole('button', { name: 'Canvas', exact: true });
    await expect(canvasToggle).toHaveAttribute('aria-pressed', 'false');
    await canvasToggle.click();
    await page.getByRole('navigation', { name: 'Views', exact: true }).getByRole('button', { name: /^Repository/ }).click();
    const repository = page.getByRole('complementary', { name: 'Repository', exact: true });
    const conversation = page.getByRole('complementary', { name: 'Conversation', exact: true });
    await repository.locator('.repository-file').click();
    await expect(page.getByLabel('Unified diff')).toContainText('+new value');
    const filePane = page.getByRole('region', { name: 'File view', exact: true });
    await expect(filePane).toBeVisible();
    await expect(conversation).toBeVisible();
    expect((await page.locator('.canvas-workspace').boundingBox())!.width).toBeGreaterThanOrEqual(360);
    expect((await repository.boundingBox())!.width).toBeGreaterThanOrEqual(268);
    expect((await filePane.boundingBox())!.width).toBeGreaterThanOrEqual(320);
    await page.screenshot({ path: testInfo.outputPath('diff-inspector.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect(filePane).toBeVisible();
    expect(await page.locator('.app-shell').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1560, height: 900 });
    await expect(repository).toBeVisible();
    await expect(conversation).toBeVisible();
    await expect(page.locator('.canvas-workspace')).toBeVisible();
  });

  for (const width of [1440]) {
    test(`activity bar keeps global navigation anchored with clear selection: ${appearance} ${width}`, async ({ page, request }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), appearance);
      await openWorkspace(page, request);
      const bar = page.getByRole('navigation', { name: 'Views', exact: true });
      const history = bar.getByRole('button', { name: 'History', exact: true });
      const input = page.getByRole('textbox', { name: 'Instruction', exact: true });
      await input.fill('Keep this draft while navigating');
      await history.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(history).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(history).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('complementary', { name: 'Canvas history', exact: true })).toBeVisible();

      const barBox = (await bar.boundingBox())!;
      const selectedBox = (await history.boundingBox())!;
      expect(selectedBox.x).toBeGreaterThan(barBox.x + 2);
      expect(selectedBox.x + selectedBox.width).toBeLessThan(barBox.x + barBox.width - 2);
      const selection = await history.evaluate(node => {
        // Resolve the tokens independently of MUI's animated selection background.
        const probe = document.createElement('span');
        probe.style.color = 'var(--plot)';
        probe.style.backgroundColor = 'var(--plot-wash)';
        node.append(probe);
        const color = getComputedStyle(probe).color;
        const background = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return {
          marker: getComputedStyle(node, '::before').content,
          markerHeight: parseFloat(getComputedStyle(node, '::before').height),
          focus: getComputedStyle(node).outlineStyle,
          color, background,
        };
      });
      expect(selection.marker).not.toBe('none');
      expect(selection.markerHeight).toBeGreaterThan(0);
      expect(selection.markerHeight).toBeLessThan(selectedBox.height);
      expect(selection.focus).toBe('solid');
      await history.hover();
      await expect(history).toHaveCSS('color', selection.color);
      await expect(history).toHaveCSS('background-color', selection.background);
      await page.screenshot({ path: testInfo.outputPath('workspace.png'), animations: 'disabled' });

      const deputy = bar.getByRole('button', { name: 'Deputy', exact: true });
      const arena = bar.getByRole('link', { name: 'Arena', exact: true });
      const inbox = bar.getByRole('link', { name: /^Inbox/ });
      const more = bar.getByRole('button', { name: 'More', exact: true });
      const positions = async () => Promise.all([deputy.boundingBox(), arena.boundingBox(), inbox.boundingBox(), more.boundingBox()]);
      const anchored = await positions();
      for (let index = 1; index < anchored.length; index += 1) {
        const previous = anchored[index - 1]!;
        const gap = anchored[index]!.y - previous.y - previous.height;
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThanOrEqual(8);
      }
      expect(900 - anchored[3]!.y - anchored[3]!.height).toBeLessThanOrEqual(12);

      await page.setViewportSize({ width, height: 390 });
      const shortMore = (await more.boundingBox())!;
      expect(shortMore.y + shortMore.height).toBeLessThanOrEqual(390);
      await page.setViewportSize({ width, height: 900 });

      await arena.click();
      await expect(page.getByRole('main', { name: 'Arena', exact: true })).toBeVisible();
      await expect(history).toHaveCount(0);
      await expect(arena).toHaveAttribute('aria-current', 'page');
      await expect(arena).toHaveCSS('color', selection.color);
      await expect(arena).toHaveCSS('background-color', selection.background);
      expect(await positions()).toEqual(anchored);
      await page.screenshot({ path: testInfo.outputPath('arena.png'), animations: 'disabled' });
      await inbox.click();
      await expect(page).toHaveURL(/\/arena\/inbox$/);
      await expect(inbox).toHaveAttribute('aria-current', 'page');
      await expect(inbox).toHaveCSS('color', selection.color);
      await expect(inbox).toHaveCSS('background-color', selection.background);
      expect(await positions()).toEqual(anchored);
      await page.goBack();
      await page.goBack();
      await expect(history).toBeVisible();
      expect(await positions()).toEqual(anchored);
      await history.click();
      await expect(history).toHaveAttribute('aria-pressed', 'false');
      await expect(input).toHaveValue('Keep this draft while navigating');

      await more.focus();
      await page.keyboard.press('Enter');
      const menu = page.locator('.desktop-picker-paper:visible');
      await expect(menu.getByRole('group', { name: 'Theme', exact: true })).toBeVisible();
      await expect(menu.getByRole('button', { name: 'Deputy', exact: true })).toHaveCount(0);
      await deputy.focus();
      await page.keyboard.press('Enter');
      const deputyDialog = page.getByRole('dialog', { name: 'Deputy', exact: true });
      await expect(deputyDialog).toBeVisible();
      await expect(menu).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(deputyDialog).toBeHidden();
      await expect(deputy).toBeFocused();

      await page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab', { selected: true }).press('Delete');
      await expect(page.getByRole('heading', { name: 'No open sessions', exact: true })).toBeVisible();
      await expect(history).toHaveCount(0);
      expect(await positions()).toEqual(anchored);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'No open sessions', exact: true })).toBeVisible();
      expect(await positions()).toEqual(anchored);
    });
  }

  for (const width of [1440, 1000, 360]) {
    test(`conversation starters preserve drafts and stay within the workspace: ${appearance} ${width}`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), appearance);
      const session = (await openWorkspace(page, request))!;
      const conversation = page.getByRole('complementary', { name: 'Conversation' });
      const input = conversation.getByRole('textbox', { name: 'Instruction' });
      const send = conversation.getByRole('button', { name: 'Send', exact: true });
      const starters = conversation.getByRole('region', { name: 'Get started' });
      await expect(starters).toBeVisible();
      await expect(send).toBeDisabled();
      for (const label of ['Explore the project', 'Review changes', 'Plan a change']) {
        const starter = starters.getByRole('button', { name: label, exact: true });
        await starter.focus();
        await page.keyboard.press('Enter');
        await expect(input).not.toHaveValue('');
        await expect(input).toBeFocused();
        await expect(send).toBeEnabled();
        await expect(starter).toBeDisabled();
        // Choosing a starting point prepares a draft; it never sends a turn.
        const { session: stored } = await (await request.get(`/api/sessions/${session.id}`)).json();
        expect(stored.messages).toEqual([]);
        await input.fill('Keep my own draft');
        await expect(starters.getByRole('button', { name: 'Explore the project', exact: true })).toBeDisabled();
        await expect(input).toHaveValue('Keep my own draft');
        await input.fill('');
      }
      for (const element of [conversation, page.locator('.instruction-composer')]) {
        expect(await element.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
      const box = (await send.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(900);
      await expect(page.locator('html')).toHaveAttribute('data-appearance', appearance);
    });
  }

  test(`project workspace keeps browsing and session creation reachable: ${appearance}`, async ({ page, request }) => {
    await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), appearance);
    await openWorkspace(page, request, false);
    for (const width of [1440, 1000, 900, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByRole('complementary', { name: 'Files', exact: true })).toBeVisible();
      await expect(page.locator('.app-header').getByRole('button', { name: 'New session', exact: true })).toBeVisible();
      await expect.poll(() => page.locator('body').evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.locator('.app-header').getByRole('button', { name: 'New session', exact: true }).click();
    await page.getByRole('button', { name: 'Write first message', exact: true }).click();
    await startWithMessage(page, 'Review the current checkout.');
    await expect(page.getByRole('textbox', { name: 'Instruction' })).toBeFocused();
    await expect(page.getByRole('complementary', { name: 'Conversation' })).toContainText('Review the current checkout.');
  });
}
