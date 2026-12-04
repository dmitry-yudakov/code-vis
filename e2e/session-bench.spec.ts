import { readFile } from 'node:fs/promises';
import { expect, fetchArenaSnapshot, fulfillArenaSnapshot, test } from './arena-stream';
import type { ArenaSnapshot, CheckoutsResponse, PublicSession } from '../src/shared/types';
import { sessionTab } from './session-tabs';

for (const width of [1280, 390]) test(`bench, reload and resume a conversation with its draft at ${width}px`, async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width, height: width === 390 ? 667 : 720 });
  await page.addInitScript(dark => localStorage.setItem('code-ai:theme', dark ? 'dark' : 'light'), width === 390);
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const checkout = checkouts.find(item => item.relativePath === 'beta')!;
  const { project } = await (await request.post('/api/projects', { data: { name: `Bench ${width} ${Date.now()}`, checkoutIds: [checkout.id] } })).json();
  const create = async (): Promise<PublicSession> => (await (await request.post('/api/sessions', {
    data: { projectId: project.id, provider: 'claude' },
  })).json()).session;
  const session = await create();
  const sibling = width === 1280 ? await create() : undefined;
  const prompt = 'Keep this conversation for later.';
  const turn = await request.post('/api/agent/message', { data: {
    sessionId: session.id, participantId: session.primaryAgentId, messageId: crypto.randomUUID(), mode: 'ask', text: prompt, diagramAttachments: [],
  } });
  expect(turn.ok()).toBe(true);
  await page.goto(`/?session=${session.id}`);
  const conversation = page.getByRole('complementary', { name: 'Conversation', exact: true });
  await expect(conversation.getByText(prompt, { exact: true }).last()).toBeVisible();
  const draft = `Continue here on the ${width}px screen`;
  await conversation.locator('textarea').fill(draft);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Bench session', exact: true })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  const header = conversation.locator(':scope > header');
  const actions = header.getByRole('button', { name: 'Session actions', exact: true });
  const title = (await header.locator('strong').boundingBox())!;
  await expect(actions).toBeInViewport({ ratio: 1 });
  const trigger = (await actions.boundingBox())!;
  const gap = trigger.x - (title.x + title.width);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(8);
  await actions.press('Enter');
  const menu = page.getByRole('menu', { name: 'Session actions' });
  const bench = menu.getByRole('menuitem', { name: 'Bench session' });
  await expect(bench).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole('menuitem', { name: 'Archive session' })).toBeEnabled();
  await expect(menu.getByRole('menuitem', { name: 'Export session' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await actions.click();
  await page.screenshot({ path: testInfo.outputPath('bench-menu.png'), animations: 'disabled' });
  await bench.click();
  if (sibling) {
    await expect(page).toHaveURL(new RegExp(sibling.id + '$'));
    await expect(sessionTab(page, session.id)).toHaveCount(0);
    await page.goto('/arena');
  }
  await expect(page).toHaveURL(/\/arena$/);
  await page.reload();
  const group = page.getByRole('region', { name: project.name, exact: true });
  await expect(group.getByRole('article')).toHaveCount(sibling ? 1 : 0);
  const shelf = group.locator('details').filter({ has: page.locator('summary', { hasText: 'Benched (1)' }) });
  await expect(shelf).toBeVisible();
  await expect(shelf.getByRole('button')).toBeHidden();
  await shelf.locator('summary').click();
  const resume = shelf.getByRole('button', { name: /^Resume / });
  await expect(resume).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('benched.png'), animations: 'disabled' });
  const { machines } = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const owner = machines.find(machine => machine.machine.kind === 'local')!;
  expect(owner.benchedSessions?.find(item => item.id === session.id)).toBeTruthy();
  expect([...owner.sessions, ...owner.archivedSessions].some(item => item.id === session.id)).toBe(false);
  if (!sibling) {
    await page.route(`**/api/sessions/${session.id}/bench`, route => route.fulfill({ status: 503, json: { error: 'Resume temporarily unavailable.' } }), { times: 1 });
    await resume.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Resume temporarily unavailable.' })).toBeVisible();
    await expect(resume).toBeEnabled();
  }
  await resume.click();
  await expect(page).toHaveURL(new RegExp(session.id + '$'));
  await expect(conversation.locator('textarea')).toHaveValue(draft);
  await expect(conversation.getByText(prompt, { exact: true }).last()).toBeVisible();
  const { session: saved } = await (await request.get(`/api/sessions/${session.id}`)).json();
  expect(saved.benchedAt).toBeUndefined();
  expect(saved.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant']);
});

for (const width of [1280, 390]) test(`resume benched work from the open project at ${width}px`, async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width, height: 720 });
  await page.addInitScript(dark => localStorage.setItem('code-ai:theme', dark ? 'dark' : 'light'), width === 390);
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const { project } = await (await request.post('/api/projects', { data: {
    name: `Project bench ${width} ${Date.now()}`, checkoutIds: [checkouts.find(item => item.relativePath === 'beta')!.id],
  } })).json();
  const create = async (projectId?: string): Promise<PublicSession> =>
    (await (await request.post('/api/sessions', { data: { provider: 'claude', projectId } })).json()).session;
  const bench = async (session: PublicSession) => {
    const response = await request.post(`/api/sessions/${session.id}/bench`, { data: { expectedRevision: session.revision, benched: true } });
    expect(response.ok()).toBe(true);
  };
  const saved = await create(project.id);
  const sibling = width === 1280 ? await create(project.id) : undefined;
  await bench(await create());
  const composer = page.getByRole('textbox', { name: 'Instruction', exact: true });
  await page.goto(`/?session=${saved.id}`);
  await composer.fill('Pick up this draft from the project');
  await bench(saved);
  await page.goto(sibling ? `/?session=${sibling.id}` : `/?project=${project.id}`);
  const header = page.getByRole('navigation', { name: 'Current project and session' });
  const picker = header.getByRole('button', { name: width === 390 ? 'Benched (1) and archived sessions' : 'Benched and archived sessions', exact: true });
  await expect(picker).toHaveText(width === 390 ? 'Benched (1)' : '');
  if (width === 1280) await expect(picker).toHaveAttribute('title', 'Benched and archived sessions · Benched (1)');
  await picker.click();
  const panel = page.getByRole('region', { name: 'Project sessions' });
  await expect(panel.getByRole('button', { name: /^Resume / })).toHaveCount(1);
  await expect(panel).toContainText('No archived sessions');
  const resume = panel.getByRole('button', { name: `Resume ${saved.title}`, exact: true });
  await expect(resume).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('project-bench.png'), animations: 'disabled' });
  if (width === 390) {
    await page.route(`**/api/sessions/${saved.id}/bench`, route => route.fulfill({ status: 503, json: { error: 'Please retry Resume.' } }), { times: 1 });
    await resume.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Please retry Resume.' })).toBeVisible();
  }
  await resume.click();
  await expect(page).toHaveURL(new RegExp(saved.id + '$'));
  await expect(panel).toBeHidden();
  await expect(composer).toHaveValue('Pick up this draft from the project');
});

test('the conversation title menu exports and archives the open session', async ({ page, request }) => {
  const { session } = await (await request.post('/api/sessions', { data: { provider: 'claude' } })).json();
  await page.goto(`/?session=${session.id}`);
  const actions = page.getByRole('button', { name: 'Session actions', exact: true });
  await actions.click();
  const menu = page.getByRole('menu', { name: 'Session actions' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    menu.getByRole('menuitem', { name: 'Export session' }).click(),
  ]);
  expect(JSON.parse(await readFile((await download.path())!, 'utf8')).session.id).toBe(session.id);
  await expect(menu).toBeHidden();
  await actions.click();
  await menu.getByRole('menuitem', { name: 'Archive session' }).click();
  await expect(page.getByRole('button', { name: 'Undo archive' })).toBeVisible();
  const { machines } = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  expect(machines.some(machine => machine.archivedSessions.some(item => item.id === session.id))).toBe(true);
});

test('an older project listing cannot discard the draft when another device benches the session', async ({ page, request }) => {
  const { project } = await (await request.post('/api/projects', { data: { name: `Shared bench ${Date.now()}` } })).json();
  const { session } = await (await request.post('/api/sessions', { data: { provider: 'claude', projectId: project.id } })).json();
  const composer = page.getByRole('complementary', { name: 'Conversation', exact: true }).locator('textarea');
  await page.goto(`/?session=${session.id}`);
  await composer.fill('My local draft before another device benches the session');
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let captured!: () => void;
  const ready = new Promise<void>(resolve => { captured = resolve; });
  await page.route(`**/api/sessions?projectId=${project.id}&view=summary`, async route => {
    const response = await route.fetch();
    captured();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.reload();
  await ready;
  try {
    await expect(composer).toHaveValue('My local draft before another device benches the session');
    const result = await request.post(`/api/sessions/${session.id}/bench`, { data: { expectedRevision: session.revision, benched: true } });
    expect(result.status()).toBe(200);
    await expect(page).toHaveURL(/\/arena$/);
  } finally { release(); }
  const shelf = page.getByRole('region', { name: project.name, exact: true });
  await shelf.locator('summary', { hasText: 'Benched (1)' }).click();
  await shelf.getByRole('button', { name: /^Resume / }).click();
  await expect(composer).toHaveValue('My local draft before another device benches the session');
});

for (const delivery of ['stream', 'refresh']) test(`a delayed Resume respects a newer Bench received by ${delivery}`, async ({ page, request }) => {
  const { session } = await (await request.post('/api/sessions', { data: { provider: 'claude' } })).json();
  const path = `/api/sessions/${session.id}/bench`;
  const park = (expectedRevision: number) => request.post(path, { data: { expectedRevision, benched: true } });
  expect((await park(session.revision)).status()).toBe(200);
  if (delivery === 'refresh') await page.route('**/api/arena', async route => {
    if (!route.request().headers().accept?.includes('application/x-ndjson')) return route.continue();
    // Deliver only the initial stream frame. The post-mutation refresh sees the newer Bench first.
    await fulfillArenaSnapshot(route, { json: await (await fetchArenaSnapshot(route)).json() });
  });
  await page.goto('/arena');
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();
  const group = page.getByRole('region', { name: 'No project', exact: true });
  const summary = group.locator('summary', { hasText: 'Benched (' });
  await summary.click();
  const resume = group.getByRole('button', { name: `Resume ${session.title}`, exact: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let saved!: (revision: number) => void;
  const resumed = new Promise<number>(resolve => { saved = resolve; });
  await page.route(`**${path}`, async route => {
    const response = await route.fetch();
    saved((await response.json()).session.revision);
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await resume.click();
  try {
    const revision = await resumed;
    if (delivery === 'stream') await expect(group.getByRole('link', { name: `Open ${session.title}`, exact: true })).toBeVisible();
    expect((await park(revision)).status()).toBe(200);
    await expect(summary).toBeVisible();
    if (delivery === 'stream') {
      await expect(group.getByRole('link', { name: `Open ${session.title}`, exact: true })).toHaveCount(0);
      // Other benched sessions can keep the shelf mounted and expanded through Resume.
      if (!await resume.isVisible()) await summary.click();
    }
  } finally { release(); }
  await expect(resume).toBeEnabled();
  await expect(page).toHaveURL(/\/arena$/);
  await resume.click();
  await expect(page).toHaveURL(new RegExp(session.id + '$'));
});
