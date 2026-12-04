import { startWithMessage } from './first-message';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { openMachineSettings } from './machine-settings';
import { showSessionSettings } from './workspace-navigation';
import type { PublicSession } from '../src/shared/types';

let server: ChildProcess;
let directory: string;
let origin: string;
test.beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'codeai-native-e2e-'));
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port)], {
    env: { ...process.env, CODEAI_SECURITY_LEVEL: 'native', CODEAI_REMOTE_ACCESS: 'local',
      CODEAI_REPOSITORIES_ROOT: path.resolve('test/fixtures/projects'), CODEAI_REPOSITORIES_DEPTH: '2',
      CODEAI_DATA_DIR: directory, CODEAI_CLAUDE_BIN: path.resolve('test/fixtures/fake-claude.mjs'),
      CODEAI_CODEX_BIN: path.resolve('test/fixtures/not-a-real-codex'),
      CLAUDE_CONFIG_DIR: path.resolve('test/fixtures/provider-homes/claude'),
      CODEX_HOME: path.resolve('test/fixtures/provider-homes/codex'),
      CODEAI_DIST_DIR: process.env.CODEAI_DIST_DIR || '.next-e2e',
    }, stdio: 'ignore',
  });
  await expect.poll(async () => {
    try { return (await fetch(`${origin}/api/health`)).status; } catch { return 0; }
  }, { timeout: 20_000 }).toBe(200);
});
test.afterEach(async ({ page }) => {
  // Finish active fixture responses before Playwright disposes the request context.
  await page.unrouteAll({ behavior: 'wait' });
});
test.afterAll(async () => {
  if (server?.exitCode === null) {
    const stopped = new Promise<void>((resolve) => server.once('exit', () => resolve()));
    server.kill('SIGTERM'); await stopped;
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function openFixture(page: Page, provider: 'claude' | 'codex', isolated = false) {
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json();
  const { project } = await (await page.request.post(`${origin}/api/projects`, { data: {
    name: `Native review ${provider} ${Date.now()}`, checkoutIds: [checkouts[0].id],
  } })).json();
  const { session } = await (await page.request.post(`${origin}/api/sessions`, { data: {
    projectId: project.id, provider, ...(isolated ? { instructions: 'isolated' } : {}),
  } })).json() as { session: PublicSession };
  await page.goto(`${origin}/?session=${session.id}`);
  return session;
}

for (const appearance of ['light', 'dark']) {
  test(`composer shows full model details with a quiet Auto trigger: ${appearance}`, async ({ page }, testInfo) => {
    await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), appearance);
    await page.route('**/api/health', async route => {
      const health = await (await route.fetch()).json();
      const codex = { ...health.providers.codex, available: true, authenticated: true,
        supportedModes: ['ask', 'plan', 'agent', 'auto', 'full'],
        models: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: ['xhigh'] }], efforts: ['xhigh'] };
      health.providers.codex = codex;
      health.executions.local.providers.codex = codex;
      await route.fulfill({ json: health });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openFixture(page, 'codex');
    const conversation = page.getByRole('complementary', { name: 'Conversation' });
    const mode = conversation.locator('.mode-menu > button');
    await mode.click();
    await page.getByRole('radio', { name: 'Auto', exact: true }).click();
    const model = conversation.locator('.model-menu > button');
    await model.click();
    await page.getByRole('radio', { name: 'GPT-6.1-Sol', exact: true }).click();
    await page.getByRole('radio', { name: 'Extra high', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(model).toBeFocused();
    await expect(model).toHaveText('GPT-6.1-Sol · Extra high');

    for (const [layout, width] of [['wide', 1440], ['docked', 1440], ['phone', 390], ['narrow-phone', 320]] as const) {
      if (layout === 'docked') await page.getByRole('button', { name: 'Canvas', exact: true }).click();
      await page.setViewportSize({ width, height: 900 });
      await expect(model).toBeVisible();
      expect(await model.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
      const row = conversation.locator('.composer-actions');
      expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      const controls = await Promise.all((await row.locator(':scope > :visible').all()).map(item => item.boundingBox()));
      for (const [index, box] of controls.entries()) {
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        if (index > 0) expect(box!.x).toBeGreaterThanOrEqual(controls[index - 1]!.x + controls[index - 1]!.width);
      }
      await conversation.getByRole('textbox', { name: 'Instruction', exact: true }).focus();
      await page.mouse.move(0, 0);
      await expect(mode).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(mode).toHaveAttribute('aria-label', 'Mode: Auto. Codex sandbox · your settings');
      await page.screenshot({ path: testInfo.outputPath(`composer-${layout}.png`), animations: 'disabled' });
    }
    await mode.click();
    const auto = page.getByRole('radio', { name: 'Auto', exact: true });
    await expect(auto).toHaveAttribute('aria-checked', 'true');
    await expect(auto).toContainText('Codex sandbox · your settings');
    await page.keyboard.press('Escape');
    await expect(mode).toBeFocused();
    const execution = conversation.locator('.execution-line');
    await expect(execution).toBeHidden();
    await showSessionSettings(conversation);
    await expect(execution).toContainText('Native');
    await expect(execution.locator('.execution-hint')).toHaveText('Codex sandbox · your settings');
    await expect(execution.locator('.instructions-part')).toHaveText(/global instructions/);
    await expect(execution.locator('.execution-hint')).toBeVisible();
  });
}

test('never falls back to Full access when it is the only supported mode', async ({ page }) => {
  await page.route('**/api/health', async (route) => {
    const health = await (await route.fetch()).json();
    const codex = { available: true, authenticated: true, supportedModes: ['full'],
      message: 'Ask and Plan unavailable: Guarded isolation failed.' };
    health.providers.codex = codex;
    health.executions.local.providers.codex = codex;
    await route.fulfill({ json: health });
  });
  await openFixture(page, 'codex');
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await expect(conversation.locator('.mode-menu > button')).toHaveText('Ask');
  await conversation.locator('textarea').fill('Do it');
  await expect(conversation.getByRole('button', { name: 'Send' })).toBeDisabled();
  await expect(conversation.locator('.composer-blocked')).toContainText('Ask and Plan unavailable');
  await conversation.locator('.mode-menu > button').click();
  await page.getByRole('radio', { name: 'Full access', exact: true }).click();
  await expect(conversation.locator('.mode-menu > button')).toHaveText('Full access');
  await expect(conversation.getByRole('button', { name: 'Send' })).toBeEnabled();
});

test('shows the isolation reason and permits an earlier Ask retry independently of the composer', async ({ page }) => {
  const session = await openFixture(page, 'claude', true);
  const patch = (snapshot: PublicSession) => snapshot.id !== session.id ? snapshot : { ...snapshot, messages: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'user', authorId: `${session.id}:human`,
      addressedParticipantId: session.primaryAgentId, text: 'Earlier Ask', createdAt: session.createdAt,
      status: 'failed', diagramAttachments: [], mode: 'ask' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', role: 'assistant', authorId: session.primaryAgentId,
      createdAt: session.createdAt, status: 'complete', rawMarkdown: 'A plan', blocks: [], mode: 'plan', planProposed: true },
  ] };
  await page.route('**/api/sessions?*', async (route) => {
    const data = await (await route.fetch()).json();
    await route.fulfill({ json: { ...data, sessions: data.sessions.map(patch) } });
  });
  await page.route(`**/api/sessions/${session.id}`, async (route) => {
    const data = await (await route.fetch()).json();
    await route.fulfill({ json: { ...data, session: patch(data.session) } });
  });
  await page.evaluate((sessionId) => {
    const key = 'code-ai:device:v1:workspace';
    const workspace = JSON.parse(localStorage.getItem(key)!);
    for (const scope of Object.values(workspace.scopes) as Array<{ views: Record<string, { defaultMode?: string }> }>) {
      if (scope.views[sessionId]) scope.views[sessionId].defaultMode = 'agent';
    }
    localStorage.setItem(key, JSON.stringify(workspace));
  }, session.id);
  await page.reload();
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const reason = 'This session runs without your global instructions, and Claude loads them itself in Native writing modes.';
  await expect(conversation.locator('.mode-menu > button')).toHaveText('Agent');
  await expect(conversation.locator('.composer-blocked')).toHaveText(reason);
  await conversation.locator('textarea').fill('Do it');
  await expect(conversation.getByRole('button', { name: 'Send' })).toBeDisabled();
  await expect(conversation.getByRole('button', { name: 'Execute plan' })).toBeDisabled();
  await expect(conversation.locator('.plan-approval')).toContainText(reason);
  await expect(conversation.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  const sent: string[] = [];
  await page.route('**/api/agent/message', async (route) => {
    sent.push(route.request().postDataJSON().mode);
    await route.fulfill({ status: 409, json: { error: 'Retry fixture received.' } });
  });
  await conversation.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(conversation.locator('.mode-menu > button')).toHaveText('Ask');
  await expect(conversation.locator('textarea')).toHaveValue('Do it\n\nEarlier Ask');
  await expect(conversation.getByRole('button', { name: 'Send' })).toBeEnabled();
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => sent).toEqual(['ask']);
});

test('runs Native modes without repeated message badges, isolates Claude, and keeps new sessions at Ask', async ({ page }) => {
  expect((await (await page.request.get(`${origin}/api/health`)).json()).securityLevel).toBe('native');
  const snapshot = await (await page.request.get(`${origin}/api/arena`)).json();
  expect(snapshot.machines[0].securityLevel).toBe('native');
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json();
  const created = await page.request.post(`${origin}/api/projects`, { data: {
    name: 'Native fixture', checkoutIds: [checkouts.find((checkout: { name: string }) => checkout.name === 'alpha').id],
  } });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  await page.goto(`${origin}/?project=${project.id}`);
  await page.locator('.new-session-menu > button').click();
  await page.getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review the current checkout.');
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await showSessionSettings(conversation);
  await expect(conversation.locator('.execution-line')).toContainText('Native');
  for (const mode of ['Agent', 'Accept edits', 'Auto', 'Full access']) {
    await conversation.locator('.mode-menu > button').click();
    await page.getByRole('radio', { name: mode, exact: true }).click();
    await conversation.locator('textarea').fill('Hello');
    await conversation.getByRole('button', { name: 'Send' }).click();
    // The fake deliberately requests an edit in every interactive mode, including Full access.
    // A request the real CLI still sends must continue to reach the ordinary permission card.
    await conversation.getByRole('button', { name: 'Deny', exact: true }).click();
    await expect(conversation.locator('.chat-message.assistant').last()).toContainText('Edit denied');
    await expect(conversation.locator('.mode-menu > button')).toHaveText(mode);
    await expect(conversation.locator('.chat-message .mode-tag')).toHaveCount(0);
  }
  await page.reload();
  await expect(conversation.locator('.mode-menu > button')).toHaveText('Full access');
  await page.locator('.new-session-menu > button').click();
  await page.locator('.desktop-picker-paper:visible').getByText('Advanced settings', { exact: true }).click();
  await page.locator('.desktop-picker-paper:visible').getByLabel('Global instructions').selectOption('isolated');
  await page.getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review the current checkout.');
  await expect(conversation.locator('.mode-menu > button')).toHaveText('Ask');
  await conversation.locator('.mode-menu > button').click();
  for (const mode of ['Agent', 'Accept edits', 'Auto', 'Full access']) {
    await expect(page.getByRole('radio', { name: mode, exact: true })).toBeDisabled();
    await expect(page.getByRole('radio', { name: mode, exact: true })).toHaveAttribute('title',
      'This session runs without your global instructions, and Claude loads them itself in Native writing modes.');
  }
  await page.goto(`${origin}/arena`);
  const settings = await openMachineSettings(page);
  const security = settings.getByRole('region', { name: 'Security level' });
  await expect(security).toContainText('Native — Local Claude and Codex write with your own setup');
  await expect(security).toContainText('Set CODEAI_SECURITY_LEVEL on this computer and restart CodeAI to change it.');
  await expect(security.locator('input, select, button')).toHaveCount(0);
});
