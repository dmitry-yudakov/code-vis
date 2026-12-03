import { startWithMessage } from './first-message';
import { sessionTab } from './session-tabs';
import { selectWorkspaceView } from './workspace-navigation';
import { spawn, execFile as callbackExecFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, test, fetchArenaSnapshot, fulfillArenaSnapshot, type Request } from './arena-stream';
import type { CheckoutsResponse, PublicSession } from '../src/shared/types';

let server: ChildProcess; let directory: string; let source: string; let origin: string;
const execFile = promisify(callbackExecFile);
const git = async (...args: string[]) => (await execFile('git', args, { cwd: source, env: {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0',
} })).stdout.trim();
test.beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'codeai-worktrees-browser-'));
  source = path.join(directory, 'source'); await mkdir(source);
  await git('init', '-q'); await git('config', 'user.name', 'Browser fixture'); await git('config', 'user.email', 'test@example.invalid');
  await writeFile(path.join(source, 'a.txt'), 'baseline'); await writeFile(path.join(source, '.gitignore'), '.env.local\n');
  await git('add', '.'); await git('commit', '-qm', 'fixture');
  await writeFile(path.join(source, 'a.txt'), 'source human work'); await writeFile(path.join(source, '.env.local'), 'source private setup');
  const socket = createServer(); await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as { port: number }).port; await new Promise<void>((resolve) => socket.close(() => resolve()));
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port)], {
    env: { ...process.env, CODEAI_SECURITY_LEVEL: 'guarded', CODEAI_REMOTE_ACCESS: 'local', CODEAI_REPOSITORIES_ROOT: source,
      CODEAI_DATA_DIR: path.join(directory, 'data'), CODEAI_WORKTREES_ROOT: path.join(directory, 'worktrees'), CODEAI_INSTALLATION_ROOT: source,
      CODEAI_CLAUDE_BIN: path.resolve('test/fixtures/fake-claude.mjs'), CODEAI_CODEX_BIN: path.resolve('test/fixtures/not-a-real-codex'),
      CLAUDE_CONFIG_DIR: path.resolve('test/fixtures/provider-homes/claude'), CODEX_HOME: path.resolve('test/fixtures/provider-homes/codex'),
      CODEAI_FAKE_MODE: 'checkpoint', CODEAI_DIST_DIR: process.env.CODEAI_DIST_DIR || '.next-e2e',
    }, stdio: 'ignore',
  });
  await expect.poll(async () => { try { return (await fetch(`${origin}/api/health`)).status; } catch { return 0; } }, { timeout: 20_000 }).toBe(200);
});
test.afterAll(async () => {
  if (server?.exitCode === null) { const stopped = new Promise<void>((resolve) => server.once('exit', () => resolve())); server.kill('SIGTERM'); await stopped; }
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('a restored session reads files and commits only in its bound worktree', async ({ page }) => {
  const catalog = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const sourceId = catalog.checkouts.find(checkout => checkout.relativePath === '.')!.id;
  const { project } = await (await page.request.post(`${origin}/api/projects`, {
    data: { name: 'Checkout selection', checkoutIds: [sourceId] },
  })).json();
  const response = await page.request.post(`${origin}/api/sessions`, { data: {
    projectId: project.id, provider: 'claude', execution: 'local', checkoutMode: 'worktree', creationRequestId: crypto.randomUUID(),
  } });
  expect(response.status()).toBe(201);
  const { session } = await response.json() as { session: PublicSession };
  const destination = path.join(directory, 'worktrees', session.worktree!.id);
  await writeFile(path.join(destination, 'a.txt'), 'worktree change');
  await writeFile(path.join(destination, 'worktree-only.txt'), 'worktree file');
  await page.addInitScript(({ projectId, sessionId, sourceId }) => {
    sessionStorage.setItem('code-ai:device:v1:workspace', JSON.stringify({ version: 1, scopes: {
      [`project:${projectId}`]: { openSessionIds: [sessionId], focusedSessionId: sessionId, views: {
        [sessionId]: { selectedCheckoutId: sourceId, composer: '', unread: 0, canvasViews: {} },
      } },
    } }));
  }, { projectId: project.id, sessionId: session.id, sourceId });
  const statusReads: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/repository/status') statusReads.push(url.searchParams.get('checkoutId')!);
  });
  await page.goto(`${origin}/?session=${session.id}`);
  await selectWorkspaceView(page, 'Files', { ensureOpen: true });
  await page.getByRole('complementary', { name: 'Files', exact: true })
    .getByRole('button', { name: 'worktree-only.txt', exact: true }).click();
  await expect(page.getByRole('region', { name: 'File view' })).toContainText('worktree file');
  await selectWorkspaceView(page, /^Repository(?:,|$)/, { ensureOpen: true });
  const changes = page.getByRole('complementary', { name: 'Repository', exact: true });
  await changes.getByRole('button', { name: 'Stage a.txt', exact: true }).click();
  await expect(changes.getByRole('button', { name: 'Unstage a.txt', exact: true })).toBeVisible();
  expect(await git('-C', destination, 'show', ':a.txt')).toBe('worktree change');
  await changes.getByRole('textbox', { name: 'Commit message' }).fill('Save worktree change');
  await changes.getByRole('button', { name: 'Commit staged (1)', exact: true }).click();
  await expect(changes).toContainText('Committed ');
  expect(new Set(statusReads)).toEqual(new Set([session.repositories[0].checkoutId]));
  expect(await git('-C', destination, 'show', 'HEAD:a.txt')).toBe('worktree change');
  expect(await git('rev-parse', 'HEAD')).toBe(session.worktree!.baseCommit);
  expect(await git('show', ':a.txt')).toBe('baseline');
  expect(await readFile(path.join(source, 'a.txt'), 'utf8')).toBe('source human work');
});

test('gear launches an independent worktree while the source task waits for approval', async ({ page }) => {
  const catalog = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const checkoutId = catalog.checkouts.find((checkout) => !checkout.worktree)!.id;
  const { project } = await (await page.request.post(`${origin}/api/projects`, {
    data: { name: `Gear worktree ${Date.now()}`, checkoutIds: [checkoutId] },
  })).json();
  const { session: sourceSession } = await (await page.request.post(`${origin}/api/sessions`, {
    data: { provider: 'claude', projectId: project.id },
  })).json() as { session: PublicSession };
  const preparedContext = { projectId: project.id, checkoutId, bindingsFingerprint: 'a'.repeat(64) };
  // The managed-parent/fixed-route transport is simulated. Worktree creation, scheduling and
  // approvals use the production server; the actual fixed route has a real-Git unit check.
  await page.route('**/api/codeai-session', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: {
      available: true, machineId: catalog.hostId, phase: 'idle', checkoutId, checkoutName: 'source',
    } });
    const body = route.request().postDataJSON();
    if (body.action === 'prepare') return route.fulfill({ json: { preparedContext, project } });
    const response = await page.request.post(`${origin}/api/sessions`, { data: {
      provider: body.provider, projectId: project.id, checkoutMode: body.checkoutMode,
      creationRequestId: body.creationRequestId, execution: 'local', instructions: body.instructions,
    } });
    return route.fulfill({ status: response.status(), json: await response.json() });
  });
  await page.goto(`${origin}/?session=${sourceSession.id}`);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await expect(sessionTab(page, sourceSession.id)).toHaveAttribute('aria-selected', 'true');
  await conversation.locator('.mode-menu > button').click();
  await page.getByRole('radio', { name: 'Agent', exact: true }).click();
  await conversation.locator('textarea').fill('Continue the source task');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByRole('button', { name: 'Allow once', exact: true })).toBeVisible();
  const relatedRuns = async () => (await (await page.request.get(`${origin}/api/agent/runs`)).json()).active;
  try {
    await expect(conversation.locator('textarea')).toBeEnabled();
    await page.locator('.more-menu > button').click();
    await page.getByRole('button', { name: 'New CodeAI session', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New CodeAI session' });
    await dialog.getByRole('button', { name: 'Settings', exact: true }).click();
    await dialog.getByLabel('Session checkout', { exact: true }).selectOption('worktree');
    await dialog.getByLabel('Mode', { exact: true }).selectOption('agent');
    await dialog.getByRole('textbox').fill('Work independently in a new checkout');
    const created = page.waitForResponse((response) => response.url().endsWith('/api/codeai-session')
      && response.request().method() === 'POST' && response.request().postDataJSON().action === 'create');
    await dialog.getByRole('button', { name: 'Start in background', exact: true }).click();
    const response = await created; expect(response.status()).toBe(201);
    const { session } = await response.json() as { session: PublicSession };
    await expect(dialog).not.toBeVisible();
    await expect(sessionTab(page, sourceSession.id)).toHaveAttribute('aria-selected', 'true');
    await expect(conversation.getByRole('button', { name: 'Allow once', exact: true })).toBeVisible();
    await expect.poll(relatedRuns).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: sourceSession.id, state: 'needs-you' }),
      expect.objectContaining({ sessionId: session.id, state: 'needs-you' }),
    ]));
    expect(await readFile(path.join(directory, 'worktrees', session.worktree!.id, 'a.txt'), 'utf8')).toBe('baseline');
    expect(await readFile(path.join(source, 'a.txt'), 'utf8')).toBe('source human work');
  } finally {
    for (const run of await relatedRuns()) await page.request.post(`${origin}/api/agent/cancel`, { data: { runId: run.runId } });
    await expect.poll(relatedRuns).toEqual([]);
  }
});

test('execution and managed checkout choices remain independent in the desktop launcher', async ({ page }) => {
  const catalog = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const { session: blocker } = await (await page.request.post(`${origin}/api/sessions`, {
    data: { provider: 'claude', checkoutId: catalog.checkouts.find((checkout) => !checkout.worktree)!.id },
  })).json() as { session: PublicSession };
  await page.route('**/api/health', async (route) => {
    const response = await route.fetch(); const health = await response.json();
    health.executions.docker = { enabled: true, providers: health.executions.local.providers };
    await route.fulfill({ response, json: health });
  });
  await page.route('**/api/checkouts', async (route) => {
    const response = await route.fetch(); const data = await response.json();
    // This browser fixture is CodeAI's self project. Supply an eligible source capability here;
    // actual Docker origin/mount validation is covered by the server and real-daemon tests.
    for (const checkout of data.checkouts) if (!checkout.worktree) delete checkout.worktreeCreation?.dockerUnavailableReason;
    await route.fulfill({ response, json: data });
  });
  await page.route('**/api/arena', async route => {
    const snapshot = await (await fetchArenaSnapshot(route)).json();
    for (const checkout of snapshot.machines[0].checkouts) if (!checkout.worktree) delete checkout.worktreeCreation?.dockerUnavailableReason;
    await fulfillArenaSnapshot(route, { json: snapshot });
  });
  await page.goto(`${origin}/?project=none`);
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  const form = page.locator('.desktop-picker-paper:visible').getByRole('form', { name: 'Create project session' });
  await form.getByRole('combobox', { name: 'Repository', exact: true }).selectOption({ label: 'source' });
  await form.getByRole('combobox', { name: 'Session checkout' }).selectOption('worktree');
  for (const execution of ['docker', 'local', 'docker']) {
    await form.getByRole('combobox', { name: 'Execution', exact: true }).selectOption(execution);
    await expect(form.getByRole('combobox', { name: 'Session checkout' })).toHaveValue('worktree');
    await expect(form.getByRole('button', { name: 'Write first message', exact: true })).toBeEnabled();
  }
  const payloads: Array<Record<string, unknown>> = [];
  const snapshot = await (await page.request.get(`${origin}/api/arena`)).json();
  const machine = snapshot.machines[0];
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    payloads.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: 'fixture retry', worktreeConflict: {
      machineId: machine.machine.id, kind: 'turn', blockingTurns: [{ sessionId: blocker.id, state: 'needs-you' }],
    } } });
  });
  await form.getByRole('button', { name: 'Write first message', exact: true }).click();
  await startWithMessage(page, 'Review the current checkout.');
  const setup = page.getByRole('dialog', { name: 'New session' });
  await expect(setup.getByRole('alert')).toContainText(blocker.title);
  await expect(setup.getByRole('alert')).toContainText('waiting for you');
  await setup.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(() => payloads.length).toBe(2);
  expect(payloads[0]).toMatchObject({ execution: 'docker', checkoutMode: 'worktree', creationRequestId: expect.any(String) });
  expect(payloads[1]).toEqual(payloads[0]);
});

for (const theme of ['light', 'dark']) test(`creates and retains a managed worktree in ${theme}`, async ({ page }) => {
  await page.addInitScript((value) => localStorage.setItem('code-ai:theme', value), theme);
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const sourceId = checkouts.find((checkout) => !checkout.worktree)!.id;
  const name = `Worktree ${theme} ${Date.now()}`;
  const { project } = await (await page.request.post(`${origin}/api/projects`, { data: { name, checkoutIds: [sourceId] } })).json();
  await page.goto(`${origin}/?project=${project.id}`);
  await page.locator('.new-session-menu > button').click();
  const form = page.getByRole('form', { name: 'Create project session' });
  await expect(form.getByRole('combobox', { name: 'Session checkout' })).toHaveValue('current');
  await form.getByRole('combobox', { name: 'Session checkout' }).selectOption('worktree');
  await expect(form).toContainText('uncommitted changes and local setup stay in the current checkout');
  await expect(form).toContainText(`Source: source`);
  const created = page.waitForResponse((response) => response.url().endsWith('/api/sessions') && response.request().method() === 'POST');
  await form.getByRole('button', { name: 'Write first message' }).focus(); await page.keyboard.press('Enter');
  await startWithMessage(page, 'Review this worktree.');
  const response = await created; expect(response.status()).toBe(201);
  const { session } = await response.json() as { session: PublicSession }; expect(session.worktree).toBeDefined();
  expect(session.projectId).toBe(project.id);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await expect(conversation).toContainText(`Worktree · ${session.worktree!.branch} · Source: source`);
  const header = (await conversation.locator(':scope > header').boundingBox())!;
  const transcript = (await conversation.locator('.conversation-scroll').boundingBox())!;
  expect(header.height).toBeLessThan(130); expect(transcript.height).toBeGreaterThan(300);
  await page.reload(); await expect(conversation).toContainText(session.worktree!.branch);
  const destination = path.join(directory, 'worktrees', session.worktree!.id);
  expect(await readFile(path.join(destination, 'a.txt'), 'utf8')).toBe('baseline');
  await expect(readFile(path.join(destination, '.env.local'))).rejects.toThrow();
  await conversation.locator('.mode-menu > button').click(); await page.getByRole('radio', { name: 'Agent', exact: true }).click();
  await conversation.locator('textarea').fill('Checkpoint change'); await conversation.getByRole('button', { name: 'Send' }).click();
  await conversation.getByRole('button', { name: 'Allow once', exact: true }).click();
  await expect(conversation.locator('.chat-message.assistant').last()).toContainText('Checkpoint fixture finished.');
  expect(await readFile(path.join(destination, 'a.txt'), 'utf8')).toBe('provider edit');
  expect(await readFile(path.join(source, 'a.txt'), 'utf8')).toBe('source human work');
  await conversation.getByRole('button', { name: 'Restore files', exact: true }).click(); await conversation.getByRole('button', { name: 'Confirm restore' }).click();
  await expect(conversation.getByLabel('Turn recovery')).toContainText('Checkout files restored');
  expect(await readFile(path.join(destination, 'a.txt'), 'utf8')).toBe('baseline');
  await page.screenshot({ path: test.info().outputPath(`worktree-${theme}.png`) });
  const nextResponse = page.waitForResponse((result) => result.url().endsWith('/api/sessions') && result.request().method() === 'POST');
  await conversation.getByRole('button', { name: 'New chat', exact: true }).click();
  await startWithMessage(page, 'Continue reviewing this worktree.');
  const next = (await (await nextResponse).json()).session as PublicSession;
  expect(next.repositories).toEqual(session.repositories); expect(next.worktree).toEqual(session.worktree);
  await expect(sessionTab(page, next.id)).toHaveAttribute('aria-selected', 'true');
  await expect(conversation).toContainText('New chat shares this worktree');
  await conversation.getByRole('button', { name: 'Deny', exact: true }).click();
  await conversation.getByRole('button', { name: 'Archive session', exact: true }).click();
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  const arena = page.getByRole('main', { name: 'Arena' });
  await expect(arena).toBeVisible(); await arena.getByRole('tab', { name: /Archived/ }).click();
  const restoreResponse = page.waitForResponse((result) => result.url().endsWith(`/sessions/${next.id}/restore`) && result.request().method() === 'POST');
  await arena.getByRole('article').filter({ hasText: name }).getByRole('button', { name: 'Restore', exact: true }).click();
  expect((await restoreResponse).status()).toBe(200);
  expect(await readFile(path.join(destination, 'a.txt'), 'utf8')).toBe('baseline');
  const restored = (await (await page.request.get(`${origin}/api/sessions/${next.id}`)).json()).session as PublicSession;
  expect(restored.worktree).toEqual(session.worktree);
});

test('retries a lost creation response with the same identity and exposes managed binding restrictions', async ({ page }) => {
  await page.goto(`${origin}/?project=none`);
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  const form = page.locator('.desktop-picker-paper:visible').getByRole('form', { name: 'Create project session' });
  await form.getByRole('combobox', { name: 'Repository', exact: true }).selectOption({ label: 'source' });
  await form.getByRole('combobox', { name: 'Session checkout' }).selectOption('worktree');
  const payloads: Array<Record<string, unknown>> = []; let saved: PublicSession | undefined;
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    payloads.push(route.request().postDataJSON());
    if (payloads.length === 1) { saved = (await (await route.fetch()).json()).session; return route.abort('failed'); }
    return route.continue();
  });
  await form.getByRole('button', { name: 'Write first message', exact: true }).click();
  await startWithMessage(page, 'Review the current checkout.');
  const setup = page.getByRole('dialog', { name: 'New session' });
  await expect(setup.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  await setup.getByRole('button', { name: 'Close setup' }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await form.getByRole('button', { name: 'Write first message', exact: true }).click();
  await setup.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(setup.getByRole('combobox', { name: 'Session checkout' })).toHaveValue('worktree');
  await setup.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(sessionTab(page, saved!.id)).toHaveAttribute('aria-selected', 'true');
  expect(payloads).toHaveLength(2); expect(payloads[1]).toEqual(payloads[0]);
  await page.getByRole('button', { name: /^Repository(?:,|$)/ }).click();
  await page.getByRole('button', { name: 'Manage repositories', exact: true }).click();
  const repositories = page.getByRole('region', { name: 'Session repositories' });
  await expect(repositories).toContainText('Repository bindings are fixed');
  await expect(repositories.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await expect(repositories.getByRole('button', { name: /^Remove/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('complementary', { name: 'Repository', exact: true }).getByRole('tab', { name: 'History', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Recent commits' })).toContainText('fixture');
  await expect(page.getByRole('list', { name: 'Recent commits' })).toContainText('Browser fixture');
  await page.reload();
  await page.locator('.project-search-trigger').click(); await page.getByRole('option', { name: 'No project' }).click();
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toContainText(saved!.worktree!.branch);
});

test('Arena creates an independent worktree and labels its source and live branch', async ({ page }) => {
  await page.goto(`${origin}/arena`);
  const arena = page.getByRole('main', { name: 'Arena' });
  await page.locator('.app-header').getByRole('button', { name: 'New session', exact: true }).click();
  const creation = page.getByRole('dialog', { name: 'New session', exact: true });
  await creation.getByRole('button', { name: 'Settings', exact: true }).click();
  await creation.getByRole('combobox', { name: 'Project', exact: true }).selectOption('');
  await creation.getByRole('combobox', { name: 'Repository', exact: true }).selectOption({ label: 'source' });
  await expect(creation.getByRole('combobox', { name: 'Session checkout' })).toHaveValue('current');
  await creation.getByRole('combobox', { name: 'Session checkout' }).selectOption('worktree');
  await expect(creation).toContainText('uncommitted changes and local setup stay in the current checkout');
  const payloads: Array<Record<string, unknown>> = [];
  await page.route('**/api/sessions', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    payloads.push(route.request().postDataJSON());
    if (payloads.length > 1) return route.continue();
    const snapshot = await (await page.request.get(`${origin}/api/arena`)).json();
    await route.fulfill({ status: 409, json: { error: 'fixture busy', worktreeConflict: {
      machineId: snapshot.machines[0].machine.id, kind: 'recovery',
    } } });
  });
  await startWithMessage(page, 'Review this project.');
  await expect(creation.getByRole('alert')).toContainText('Undo is using this repository');
  await expect(creation.getByRole('combobox', { name: 'Session checkout' })).toHaveValue('worktree');
  const response = page.waitForResponse((result) => result.url().endsWith('/api/sessions') && result.request().method() === 'POST');
  await creation.getByRole('button', { name: 'Retry', exact: true }).click();
  const { session } = await (await response).json() as { session: PublicSession };
  expect(session.worktree).toBeDefined();
  expect(payloads[1]).toEqual(payloads[0]);
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toContainText(session.worktree!.branch);
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  await expect(arena.locator(`a[href*="session=${session.id}"]`)).toContainText(`Worktree · ${session.worktree!.branch} · Source: source`);
});

test('Arena renames a benched worktree and keeps its checkout, branch and session together', async ({ page, browser }) => {
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const sourceId = checkouts.find(checkout => checkout.relativePath === '.')!.id;
  const { project } = await (await page.request.post(`${origin}/api/projects`, {
    data: { name: 'CodeAI Dev', checkoutIds: [sourceId] },
  })).json();
  const { session } = await (await page.request.post(`${origin}/api/sessions`, { data: {
    projectId: project.id, provider: 'claude', checkoutMode: 'worktree', creationRequestId: crypto.randomUUID(),
  } })).json() as { session: PublicSession };
  expect((await page.request.post(`${origin}/api/sessions/${session.id}/bench`, {
    data: { expectedRevision: session.revision, benched: true },
  })).ok()).toBe(true);
  const { id, branch } = session.worktree!;
  const original = `Worktree ${id.slice(0, 8)}`;
  const name = 'Architecture Change Atlas';
  const href = `/?project=${project.id}&worktree=${id}`;
  const workspace = await browser.newPage();
  try {
    await workspace.goto(origin + href);
    const workspaceTitle = workspace.locator('.project-search-trigger');
    await expect(workspaceTitle).toContainText(original);
    await selectWorkspaceView(workspace, 'Files', { ensureOpen: true });
    await workspace.getByRole('complementary', { name: 'Files', exact: true })
      .getByRole('button', { name: 'a.txt', exact: true }).click();
    const file = workspace.getByRole('region', { name: 'File view' });
    await expect(file).toContainText(original);
    await page.goto(`${origin}/arena`);
    await page.getByRole('checkbox', { name: 'Show worktrees separately' }).check();
    const link = page.locator(`a[href="${href}"]`);
    const tile = page.locator('section.arena-group').filter({ has: link });
    const menu = tile.getByRole('button', { name: /^Project actions for / });
    const dialog = page.getByRole('dialog', { name: 'Rename worktree' });
    const field = dialog.getByRole('textbox', { name: 'Worktree name' });
    const edit = async () => {
      await menu.click();
      await page.getByRole('menuitem', { name: 'Rename worktree' }).click();
      await expect(field).toBeFocused();
    };
    await edit();
    await expect(field).toHaveValue(original);
    await field.fill('   ');
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(menu).toBeFocused();
    await edit();
    await field.fill(name);
    const otherName = 'Atlas planning';
    const otherSave = await workspace.request.patch(`${origin}/api/projects/${project.id}/worktrees/${id}`, {
      data: { name: otherName, expectedName: original },
    });
    expect(otherSave.ok()).toBe(true);
    await field.press('Enter');
    await expect(dialog.getByRole('alert')).toContainText(otherName);
    await expect(field).toHaveValue(name);
    await field.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(link).toHaveText(`${project.name} · Worktree ${name}`);
    await expect(workspaceTitle).toContainText(name);
    await expect(file).toContainText(name);
    await workspace.route('**/api/arena', route => route.fulfill({ status: 503, body: '' }));
    const disconnected = workspace.waitForResponse(response => response.url().endsWith('/api/arena')
      && response.status() === 503 && response.request().headers().accept?.includes('ndjson') === true);
    await workspace.bringToFront();
    await workspace.evaluate(() => window.dispatchEvent(new Event('focus')));
    await disconnected;
    await menu.click();
    await page.getByRole('menuitem', { name: 'Close in Arena' }).click();
    await page.reload();
    const parent = page.getByRole('region', { name: project.name, exact: true });
    await parent.getByText('Closed worktrees (1)').click();
    await parent.getByRole('button', { name: `Reopen ${name} in Arena` }).click();
    await expect(tile).toContainText(branch);
    await tile.getByText('Benched (1)', { exact: true }).click();
    await expect(tile.getByRole('button', { name: `Resume ${session.title}` })).toBeEnabled();
    await tile.screenshot({ path: test.info().outputPath('renamed-worktree.png') });
    await tile.getByRole('button', { name: /New session in/ }).click();
    await expect(page.getByRole('dialog', { name: 'New session' })).toContainText(name);
    await expect(workspaceTitle).toContainText(name);
    await expect(file).toContainText(name);
  } finally { await workspace.close(); }
});

test('Arena opens Files and starts a first turn in an empty project worktree', async ({ page }) => {
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const sourceId = checkouts.find(checkout => checkout.relativePath === '.')!.id;
  const { project } = await (await page.request.post(`${origin}/api/projects`, {
    data: { name: 'Arena checkout identity', checkoutIds: [sourceId] },
  })).json();
  const response = await page.request.post(`${origin}/api/sessions`, { data: {
    projectId: project.id, provider: 'claude', checkoutMode: 'worktree', creationRequestId: crypto.randomUUID(),
  } });
  expect(response.status()).toBe(201);
  const { session: initial } = await response.json() as { session: PublicSession };
  const id = initial.worktree!.id;
  const destination = path.join(directory, 'worktrees', id);
  await writeFile(path.join(destination, 'destination-only.txt'), 'checkout marker');
  expect((await page.request.post(`${origin}/api/sessions/${initial.id}/archive`, { data: { expectedRevision: initial.revision } })).ok()).toBe(true);

  await page.goto(`${origin}/arena`);
  const separate = page.getByRole('checkbox', { name: 'Show worktrees separately' });
  await separate.check();
  await page.reload();
  await expect(separate).toBeChecked();
  const link = page.locator(`a[href="/?project=${project.id}&worktree=${id}"]`);
  await expect(link).toBeVisible();
  const tree = page.locator('section.arena-group').filter({ has: link });
  await expect(tree.locator('article')).toHaveCount(0);
  await writeFile(path.join(destination, 'a.txt'), 'staged edit');
  await git('-C', destination, 'add', 'a.txt');
  await writeFile(path.join(destination, 'a.txt'), 'unstaged edit');
  await writeFile(path.join(destination, '.env.local'), 'ignored fixture');
  const branch = await git('-C', destination, 'symbolic-ref', 'HEAD');
  const tip = await git('-C', destination, 'rev-parse', 'HEAD');
  const mutations: string[] = [];
  const trackMutation = (request: Request) => {
    if (new URL(request.url()).pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method())) mutations.push(request.url());
  };
  page.on('request', trackMutation);
  await tree.getByRole('button', { name: /^Project actions for / }).click();
  await page.getByRole('menuitem', { name: 'Close in Arena' }).click();
  await expect(link).toHaveCount(0);
  await page.reload();
  const parent = page.getByRole('region', { name: project.name, exact: true });
  await parent.getByText('Closed worktrees (1)').click();
  await parent.getByRole('button', { name: /^Reopen .+ in Arena$/ }).click();
  await expect(link).toBeVisible();
  page.off('request', trackMutation);
  expect(mutations).toEqual([]);
  expect(await git('-C', destination, 'symbolic-ref', 'HEAD')).toBe(branch);
  expect(await git('-C', destination, 'rev-parse', 'HEAD')).toBe(tip);
  expect(await git('-C', destination, 'show', ':a.txt')).toBe('staged edit');
  expect(await readFile(path.join(destination, 'a.txt'), 'utf8')).toBe('unstaged edit');
  expect(await readFile(path.join(destination, '.env.local'), 'utf8')).toBe('ignored fixture');
  await link.click();
  await expect(page).toHaveURL(`${origin}/?project=${project.id}&worktree=${id}`);
  await selectWorkspaceView(page, 'Files', { ensureOpen: true });
  await page.getByRole('complementary', { name: 'Files', exact: true })
    .getByRole('button', { name: 'destination-only.txt', exact: true }).click();
  await expect(page.getByRole('region', { name: 'File view' })).toContainText('checkout marker');
  await page.goBack();
  await tree.getByRole('button', { name: /New session in/ }).click();
  const setup = page.getByRole('dialog', { name: 'New session' });
  await setup.getByRole('combobox', { name: 'Mode', exact: true }).selectOption('agent');
  const created = page.waitForResponse(item => item.url().endsWith('/api/sessions') && item.request().method() === 'POST');
  await startWithMessage(page, 'Update this checkout.');
  const result = await created;
  expect(result.status()).toBe(201);
  const { session } = await result.json() as { session: PublicSession };
  expect(session.worktree?.id).toBe(id);
  expect(session.repositories[0].checkoutId).toBe(initial.repositories[0].checkoutId);
  const chat = page.getByRole('complementary', { name: 'Conversation' });
  await chat.getByRole('button', { name: 'Allow once', exact: true }).click();
  await expect(chat).toContainText('Checkpoint fixture finished.');
  expect(await readFile(path.join(destination, 'a.txt'), 'utf8')).toBe('provider edit');
  expect(await readFile(path.join(source, 'a.txt'), 'utf8')).toBe('source human work');
});

test('a live handoff keeps the draft and removes the source file from its context', async ({ page }) => {
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const sourceId = checkouts.find(checkout => checkout.relativePath === '.')!.id;
  const { project } = await (await page.request.post(`${origin}/api/projects`, {
    data: { name: 'Live binding', checkoutIds: [sourceId] },
  })).json();
  const { session } = await (await page.request.post(`${origin}/api/sessions`, {
    data: { projectId: project.id, provider: 'claude' },
  })).json() as { session: PublicSession };
  await page.goto(`${origin}/?session=${session.id}`);
  await selectWorkspaceView(page, 'Files', { ensureOpen: true });
  const files = page.getByRole('complementary', { name: 'Files', exact: true });
  await files.getByRole('button', { name: 'a.txt', exact: true }).click();
  const chip = page.locator('.instruction-composer [aria-label="File context"]');
  await expect(chip).toContainText('a.txt');
  const input = page.getByRole('textbox', { name: 'Instruction', exact: true });
  await input.fill('Keep this draft');
  const change = await page.request.post(`${origin}/api/sessions/${session.id}/worktree`, { data: {
    requestId: crypto.randomUUID(), sourceCheckoutId: sourceId, target: { kind: 'create', name: 'new-directory' },
  } });
  expect(change.ok(), await change.text()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(chip).toHaveCount(0);
  await expect(input).toHaveValue('Keep this draft');
  await expect(page.getByRole('tab', { name: 'a.txt', exact: true })).toHaveCount(0);
  await files.getByRole('button', { name: 'a.txt', exact: true }).click();
  await expect(page.getByRole('region', { name: 'File view' })).toContainText('baseline');
});

test('a project URL naming another project’s worktree shows an error without reading the source', async ({ page }) => {
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const sourceId = checkouts.find(checkout => checkout.relativePath === '.')!.id;
  const createProject = async (name: string) => (await (await page.request.post(`${origin}/api/projects`, {
    data: { name, checkoutIds: [sourceId] },
  })).json()).project;
  const owner = await createProject('Scoped link owner'), other = await createProject('Scoped link peer');
  const { session } = await (await page.request.post(`${origin}/api/sessions`, { data: {
    projectId: owner.id, provider: 'claude', checkoutMode: 'worktree', creationRequestId: crypto.randomUUID(),
  } })).json() as { session: PublicSession };
  const reads: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/repository/')) reads.push(request.url()); });
  await page.goto(`${origin}/?project=${other.id}&worktree=${session.worktree!.id}`);
  await expect(page.getByRole('alert').filter({ hasText: 'This worktree is unavailable for this project.' })).toBeVisible();
  expect(reads).toEqual([]);
});

test('Session actions switches an idle conversation and scopes Undo to its original worktree', async ({ page }) => {
  const { checkouts } = await (await page.request.get(`${origin}/api/checkouts`)).json() as CheckoutsResponse;
  const sourceId = checkouts.find(checkout => checkout.relativePath === '.')!.id;
  const { project } = await (await page.request.post(`${origin}/api/projects`, {
    data: { name: 'Switch and restore', checkoutIds: [sourceId] },
  })).json();
  const { session } = await (await page.request.post(`${origin}/api/sessions`, { data: {
    projectId: project.id, provider: 'claude', checkoutMode: 'worktree', creationRequestId: crypto.randomUUID(),
  } })).json() as { session: PublicSession };
  await page.goto(`${origin}/?session=${session.id}`);
  const chat = page.getByRole('complementary', { name: 'Conversation' });
  await chat.locator('.mode-menu > button').click();
  await page.getByRole('radio', { name: 'Agent', exact: true }).click();
  await chat.getByRole('textbox', { name: 'Instruction', exact: true }).fill('Change a.txt here.');
  await chat.getByRole('button', { name: 'Send', exact: true }).click();
  await chat.getByRole('button', { name: 'Allow once', exact: true }).click();
  await expect(chat.getByRole('button', { name: 'Restore files' })).toBeVisible();

  await chat.getByRole('button', { name: 'Session actions' }).click();
  await page.getByRole('menuitem', { name: 'Use worktree…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Use worktree' });
  await dialog.getByLabel('Worktree name').fill('Parallel development');
  await dialog.getByRole('button', { name: 'Use worktree' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(chat.getByRole('button', { name: 'Restore files' })).toHaveCount(0);
  await expect(chat.getByRole('alert').filter({ hasText: 'This checkpoint belongs to' })).toContainText(session.worktree!.id.slice(0, 8));
  await expect(sessionTab(page, session.id)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await (await page.request.get(`${origin}/api/sessions/${session.id}`)).json()).session.worktree?.name).toBe('Parallel development');
  expect(await readFile(path.join(directory, 'worktrees', session.worktree!.id, 'a.txt'), 'utf8')).toBe('provider edit');
});
