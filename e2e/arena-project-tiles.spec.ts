import { expect, test, fulfillArenaSnapshot, pushArenaSnapshot, type APIRequestContext, type Route } from './arena-stream';
import type { ArenaSnapshot, CheckoutsResponse, DurableProject, PublicSession } from '../src/shared/types';

async function projectFixture(request: APIRequestContext, sessionCounts = [3, 1, 1, 1, 1, 1]) {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const checkoutId = checkouts.find(item => item.relativePath === 'alpha')!.id;
  const projects: DurableProject[] = [];
  const sessions: PublicSession[] = [];
  for (let i = 0; i < sessionCounts.length; i++) {
    const { project } = await (await request.post('/api/projects', { data: { name: `Project ${i + 1}`, checkoutIds: [checkoutId] } })).json() as { project: DurableProject };
    projects.push(project);
    for (let j = 0; j < sessionCounts[i]; j++) {
      sessions.push((await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json()).session);
    }
  }
  const snapshot = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const owner = snapshot.machines.find(machine => machine.machine.kind === 'local')!;
  snapshot.machines = [owner]; owner.projects = projects; owner.archivedSessions = [];
  owner.sessions = sessions.map(session => owner.sessions.find(item => item.id === session.id)!);
  owner.runs = { active: [], recent: [] };
  owner.sessions.forEach((session, index) => {
    session.title = `Session ${index + 1}`;
    session.updatedAt = new Date(Date.UTC(2026, 10, 8, 12, 0, 7 - index)).toISOString();
    session.lastMessage = { role: 'assistant', author: 'Claude', text: index === 0
      ? 'A longer saved response with enough detail to expand.\n'.repeat(10)
      : 'Ready for the next instruction. The latest saved response is available here in Arena.', truncated: false };
  });
  return { snapshot, owner, projects, sessions };
}

test('project handles reorder tiles within their machine and keep the chosen order', async ({ page, request }) => {
  await page.setViewportSize({ width: 2048, height: 1200 });
  const { snapshot, owner, projects } = await projectFixture(request, [1, 1, 0]);
  const remote = structuredClone(owner);
  remote.machine = { ...remote.machine, id: crypto.randomUUID(), kind: 'remote', label: 'Other machine', state: 'offline' };
  snapshot.machines.push(remote);
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.goto('/arena');
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();

  const local = page.getByRole('region', { name: owner.machine.label, exact: true });
  const other = page.getByRole('region', { name: remote.machine.label, exact: true });
  const names = (machine: typeof local) => machine.locator('.arena-group > header h3');
  const [first, second, empty] = projects.map(project => project.name);
  const firstTile = local.getByRole('region', { name: first, exact: true });
  const handle = firstTile.getByRole('button', { name: `Reorder ${first}`, exact: true });
  const newSession = firstTile.getByRole('button', { name: `New session in ${first}`, exact: true });
  const emptyTile = local.getByRole('region', { name: empty, exact: true });
  const input = firstTile.getByRole('textbox');
  await input.fill('Keep my draft with its project');
  await expect(names(local)).toHaveText([first, second, empty]);
  expect((await handle.boundingBox())!.x).toBeGreaterThan((await newSession.boundingBox())!.x);
  const otherOrder = await names(other).allTextContents();

  await handle.dragTo(emptyTile);
  await expect(names(local)).toHaveText([second, empty, first]);
  await expect(input).toHaveValue('Keep my draft with its project');

  await handle.dragTo(other.getByRole('region', { name: second, exact: true }));
  await expect(names(other)).toHaveText(otherOrder);
  await expect(names(local)).toHaveText([second, empty, first]);

  await handle.focus();
  await handle.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Move earlier' }).press('Enter');
  await expect(names(local)).toHaveText([second, first, empty]);
  await expect(handle).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: `Moved ${first}` })).toHaveText(`Moved ${first} to position 2 of 3.`);

  await handle.press('Enter');
  await page.getByRole('menuitem', { name: 'Move later' }).press('Enter');
  await expect(names(local)).toHaveText([second, empty, first]);
  await expect(handle).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: `Moved ${first}` })).toHaveText(`Moved ${first} to position 3 of 3.`);

  owner.projects.push({ ...projects[2], id: crypto.randomUUID(), name: 'New project' });
  await pushArenaSnapshot(page);
  const chosenOrder = [second, empty, first, 'New project'];
  await expect(names(local)).toHaveText(chosenOrder);

  // A handle can disappear before dragend reaches it when the view switches to the phone layout.
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await handle.dispatchEvent('dragstart', { dataTransfer });
  await expect(local.locator('.arena-project-dragging')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(handle).toHaveCount(0);
  await page.setViewportSize({ width: 2048, height: 1200 });
  await expect(handle).toBeVisible();
  await expect(local.locator('.arena-project-dragging')).toHaveCount(0);

  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(handle).toHaveCount(0);
  await expect(names(local)).toHaveText(chosenOrder);
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();
  await page.reload();
  await expect(handle).toBeVisible();
  await expect(names(local)).toHaveText(chosenOrder);
  await expect(names(other)).toHaveText(otherOrder);
  await expect(input).toHaveValue('Keep my draft with its project');
});

for (const theme of ['light', 'dark']) test(`project tiles use desktop width and adapt without losing drafts: ${theme}`, async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 2048, height: 1200 });
  await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), theme);
  const { snapshot, projects } = await projectFixture(request);
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.goto('/arena');
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();
  const arena = page.getByRole('main', { name: 'Arena', exact: true });
  const panels = page.locator('.arena-group');
  await expect(panels).toHaveCount(6);
  const wide = await panels.evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height };
  }));
  expect(Math.abs(wide[0].y - wide[1].y)).toBeLessThan(2);
  expect(Math.abs(wide[1].y - wide[2].y)).toBeLessThan(2);
  expect(Math.abs(wide[0].height - wide[1].height)).toBeLessThan(2);
  expect(Math.abs(wide[1].height - wide[2].height)).toBeLessThan(2);
  expect(wide[1].x).toBeGreaterThan(wide[0].x + wide[0].width);
  expect(wide[2].x).toBeGreaterThan(wide[1].x + wide[1].width);
  expect(wide[3].y).toBeGreaterThanOrEqual(wide[0].y + wide[0].height);
  expect(Math.abs(wide[3].y - wide[5].y)).toBeLessThan(2);
  expect(Math.abs(wide[3].x - wide[0].x)).toBeLessThan(2);
  const grid = (await page.locator('.arena-groups').boundingBox())!;
  expect(grid.width).toBeGreaterThan(1800);
  const heading = (await arena.locator('.arena-view-controls').boundingBox())!;
  expect(Math.abs(heading.x - grid.x)).toBeLessThan(2);
  expect(Math.abs(heading.width - grid.width)).toBeLessThan(2);
  const first = page.getByRole('region', { name: projects[0].name, exact: true });
  const cards = await first.locator('.arena-card').evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height };
  }));
  expect(Math.abs(cards[0].y - cards[1].y)).toBeLessThan(2);
  expect(Math.abs(cards[0].height - cards[1].height)).toBeLessThan(2);
  expect(cards[2].y).toBeGreaterThanOrEqual(cards[0].y + cards[0].height);
  for (const card of cards) {
    expect(card.x).toBeGreaterThan(wide[0].x);
    expect(card.x + card.width).toBeLessThan(wide[0].x + wide[0].width);
  }
  await expect(panels.last().getByRole('button', { name: `New session in ${projects[5].name}`, exact: true })).toBeEnabled();
  const input = first.getByRole('textbox').first();
  await input.fill('Keep this project draft');
  const replyBottoms = await first.locator('.arena-tile-reply').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().bottom));
  expect(Math.abs(replyBottoms[0] - replyBottoms[1])).toBeLessThan(2);
  await first.getByRole('button', { name: 'Show more', exact: true }).click();
  await expect(first.getByRole('button', { name: 'Show less', exact: true })).toBeVisible();
  expect(await first.locator('.arena-card').evaluateAll(nodes => nodes.every(node => node.scrollHeight <= node.clientHeight))).toBe(true);
  await first.getByRole('button', { name: 'Show less', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('projects-desktop.png'), fullPage: false });
  for (const [width, columns] of [[1440, 2], [1000, 1], [741, 1]] as const) {
    await page.setViewportSize({ width, height: 1000 });
    await expect.poll(() => panels.evaluateAll(nodes => {
      const firstRow = nodes[0].getBoundingClientRect().y;
      return nodes.filter(node => Math.abs(node.getBoundingClientRect().y - firstRow) < 2).length;
    })).toBe(columns);
    await expect(input).toHaveValue('Keep this project draft');
    expect(await arena.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await page.screenshot({ path: testInfo.outputPath('projects-narrow-desktop.png') });
  await page.setViewportSize({ width: 2048, height: 1200 });
  await page.getByRole('button', { name: 'List', exact: true }).click();
  expect((await page.locator('.arena-groups').boundingBox())!.width).toBeLessThanOrEqual(1440);
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();
  await expect(input).toHaveValue('Keep this project draft');
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.getByRole('button', { name: 'Tiles', exact: true })).toHaveCount(0);
  await expect(page.locator('.arena-tile-body')).toHaveCount(0);
  expect(await arena.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('projects-phone.png') });
  await page.setViewportSize({ width: 2048, height: 1200 });
  await expect(input).toHaveValue('Keep this project draft');
  await page.reload();
  await expect(input).toHaveValue('Keep this project draft');
  await first.getByRole('button', { name: `New session in ${projects[0].name}`, exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'New session', exact: true })).toBeVisible();
});

for (const theme of ['light', 'dark']) test(`empty projects use compact columns alongside equal-height populated panels: ${theme}`, async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), theme);
  const { snapshot, owner, projects } = await projectFixture(request, [1, 2, 2, 1, 1, 0, 0, 0]);
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.goto('/arena');
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();
  const panels = page.locator('.arena-group');
  await expect(panels).toHaveCount(8);
  const boxes = await panels.evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height };
  }));
  expect(Math.abs(boxes[0].y - boxes[2].y)).toBeLessThan(2);
  expect(boxes[3].y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height);
  expect(Math.abs(boxes[3].y - boxes[4].y)).toBeLessThan(2);
  expect(Math.abs(boxes[0].height - boxes[1].height)).toBeLessThan(2);
  expect(Math.abs(boxes[1].height - boxes[2].height)).toBeLessThan(2);
  const grid = (await page.locator('.arena-project-grid').boundingBox())!;
  expect(Math.abs(boxes[5].x + boxes[5].width - grid.x - grid.width)).toBeLessThan(2);
  for (const empty of boxes.slice(5)) {
    expect(Math.abs(empty.width - boxes[0].width)).toBeLessThan(2);
    expect(empty.height).toBeLessThan(boxes[4].height * .5);
  }
  expect(Math.abs(boxes[5].y - boxes[4].y)).toBeLessThan(2);
  expect(boxes[6].y).toBeGreaterThanOrEqual(boxes[4].y + boxes[4].height);
  expect(Math.abs(boxes[6].y - boxes[7].y)).toBeLessThan(2);
  const initialNames = await panels.locator(':scope > header h3').allTextContents();
  expect(initialNames.slice(0, 5)).toEqual(projects.slice(0, 5).map(project => project.name));
  const firstInput = panels.first().getByRole('textbox').first();
  await firstInput.fill('Keep my draft and focus while projects resize');
  await page.screenshot({ path: testInfo.outputPath('active-project-space.png') });
  const empty = page.getByRole('region', { name: projects[5].name, exact: true });
  await expect(empty.getByRole('button', { name: `New session in ${projects[5].name}`, exact: true })).toBeEnabled();
  owner.sessions.push({ ...owner.sessions[3], id: crypto.randomUUID(), projectId: projects[5].id, title: 'A newly active project' });
  await pushArenaSnapshot(page);
  await expect(empty.getByRole('textbox')).toHaveCount(1);
  expect((await empty.boundingBox())!.width).toBeGreaterThanOrEqual(520);
  await expect(firstInput).toHaveValue('Keep my draft and focus while projects resize');
  await expect(firstInput).toBeFocused();
  for (const width of [1440, 1000, 741]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await panels.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
    await expect(firstInput).toHaveValue('Keep my draft and focus while projects resize');
    await expect(firstInput).toBeFocused();
  }
  await expect(panels.locator(':scope > header h3')).toHaveText(initialNames);
  owner.sessions.pop();
  await pushArenaSnapshot(page);
  await expect(empty.getByRole('textbox')).toHaveCount(0);
  expect((await empty.boundingBox())!.height).toBeLessThan(boxes[4].height * .5);
  await expect(firstInput).toBeFocused();
  expect(await page.getByRole('main', { name: 'Arena', exact: true }).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('project panels contain long names and keep machine boundaries and offline guards', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { snapshot, owner, projects } = await projectFixture(request, [3, 1, 1, 1, 1, 0]);
  projects[0].name = 'LongProject'.repeat(20);
  projects[5].name = 'LongEmptyProject'.repeat(20);
  owner.checkouts.find(item => item.id === projects[0].repositories[0].checkoutId)!.name = 'LongRepository'.repeat(20);
  const remote = structuredClone(owner);
  remote.machine = { ...remote.machine, id: crypto.randomUUID(), kind: 'remote', label: 'Offline executor', state: 'offline' };
  snapshot.machines.push(remote);
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.goto('/arena');
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();
  const localRegion = page.getByRole('region', { name: owner.machine.label, exact: true });
  const remoteRegion = page.getByRole('region', { name: remote.machine.label, exact: true });
  await expect(localRegion.locator('.arena-group')).toHaveCount(6);
  await expect(remoteRegion.locator('.arena-group')).toHaveCount(6);
  const localBounds = (await localRegion.boundingBox())!, remoteBounds = (await remoteRegion.boundingBox())!;
  expect(remoteBounds.y).toBeGreaterThanOrEqual(localBounds.y + localBounds.height);
  for (const width of [1440, 1000, 741]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.getByRole('main', { name: 'Arena', exact: true }).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await localRegion.locator('.arena-group').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
  }
  const remotePanel = remoteRegion.locator('.arena-group').first();
  await expect(remotePanel.getByRole('button', { name: /^New session in/ })).toBeDisabled();
  await expect(remotePanel.getByRole('textbox').first()).toBeDisabled();
  await expect(remotePanel.getByRole('button', { name: 'Archive session', exact: true }).first()).toBeDisabled();
  await expect(remotePanel.getByRole('link', { name: /^Open project/ })).toBeDisabled();
  await expect(remotePanel.getByRole('link', { name: /^Open Session/ })).toHaveCount(0);
  await localRegion.locator('.arena-group').first().screenshot({ path: testInfo.outputPath('long-project-names.png') });
});

test('worktree tiles close and reopen across renames while keeping sessions, drafts and machines separate', async ({ page, request }) => {
  const { snapshot, owner, projects } = await projectFixture(request, [3, 0]);
  const project = projects[0];
  const tree = { id: crypto.randomUUID(), name: 'calendar-sync', branch: 'calendar-branch',
    originCheckoutId: project.repositories[0].checkoutId, baseCommit: 'a'.repeat(40) };
  const checkout = { id: 'worktree-checkout', name: 'Worktree', relativePath: 'worktrees/calendar', worktreeProjectId: project.id, worktree: tree, branch: tree.branch };
  owner.checkouts.push(checkout);
  for (const session of owner.sessions) { session.worktree = tree; session.repositoryCheckoutIds = [checkout.id]; }
  owner.benchedSessions = [{ ...owner.sessions.pop()!, benchedAt: new Date().toISOString() }];
  const remote = structuredClone(owner);
  remote.machine = { ...remote.machine, id: crypto.randomUUID(), label: 'Offline checkout machine', kind: 'remote', state: 'offline' };
  snapshot.machines.push(remote);
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.goto('/arena');
  await page.getByRole('button', { name: 'Tiles', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Show worktrees separately' }).check();
  const local = page.getByRole('region', { name: owner.machine.label, exact: true });
  const offline = page.getByRole('region', { name: remote.machine.label, exact: true });
  await expect(local.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  const name = `${project.name} · Worktree ${tree.name}`;
  const localTile = local.getByRole('region', { name, exact: true });
  const remoteTile = offline.getByRole('region', { name, exact: true });
  await expect(localTile.locator('article')).toHaveCount(2);
  await expect(localTile.getByRole('button', { name: 'Close in Arena' })).toHaveCount(0);
  await expect(localTile).toContainText('calendar-branch');
  await localTile.getByText('Benched (1)', { exact: true }).click();
  await expect(localTile.getByRole('button', { name: /Resume Session/ })).toBeEnabled();
  await expect(remoteTile.getByRole('link', { name: `Open project ${name}` })).toHaveAttribute('href', `/?project=${project.id}&worktree=${tree.id}&machine=${remote.machine.id}`);
  await expect(remoteTile.getByRole('button', { name: /New session/ })).toBeDisabled();
  await expect(remoteTile.getByText('Machine offline', { exact: true })).toBeVisible();
  const offlineActions = remoteTile.getByRole('button', { name: `Project actions for ${name}` });
  await offlineActions.press('Enter');
  await expect(page.getByRole('menuitem')).toHaveText(['Close in Arena']);
  await page.keyboard.press('Escape');
  await expect(offlineActions).toBeFocused();
  const unavailableOverview = (route: Route) => route.fulfill({ status: 503, body: '' });
  await page.route('**/api/arena', unavailableOverview);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(localTile.getByText('Waiting for overview', { exact: true })).toBeVisible();
  await expect(localTile.getByRole('button', { name: /New session/ })).toBeDisabled();
  await page.unroute('**/api/arena', unavailableOverview);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(localTile.getByRole('button', { name: /New session/ })).toBeEnabled();
  const reason = 'The source repository or its Git metadata moved or changed.';
  owner.checkouts.find(item => item.id === checkout.id)!.unavailableReason = reason;
  await pushArenaSnapshot(page);
  await localTile.getByText('Worktree unavailable', { exact: true }).click();
  await expect(localTile.getByText(reason, { exact: true })).toBeVisible();
  await expect(localTile.getByRole('button', { name: /New session/ })).toBeDisabled();
  await localTile.getByRole('textbox').first().fill('Keep this worktree draft');
  await localTile.getByRole('button', { name: `Project actions for ${name}` }).press('Enter');
  await page.getByRole('menuitem', { name: 'Close in Arena' }).press('Enter');
  await expect(localTile).toHaveCount(0);
  await expect(local.getByText('Closed worktrees (1)')).toBeFocused();
  await expect(remoteTile).toBeVisible();
  project.name = 'Renamed project';
  // The catalog entry can disappear while a conversation still refers to this worktree.
  owner.checkouts = owner.checkouts.filter(item => item.id !== checkout.id);
  await page.reload();
  const parent = local.getByRole('region', { name: project.name, exact: true });
  await expect(parent.locator('article')).toHaveCount(2);
  await expect(parent.getByRole('textbox').first()).toHaveValue('Keep this worktree draft');
  await parent.getByText('Benched (1)', { exact: true }).click();
  await expect(parent.getByRole('button', { name: /Resume Session/ })).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 900 });
  await parent.getByText('Closed worktrees (1)').click();
  await parent.getByRole('button', { name: 'Reopen calendar-sync in Arena' }).click();
  const reopened = local.getByRole('region', { name: 'Renamed project · Worktree calendar-sync', exact: true });
  await expect(reopened.getByRole('button', { name: 'Project actions for Renamed project · Worktree calendar-sync' })).toBeFocused();
  await reopened.getByText('Worktree unavailable', { exact: true }).click();
  await expect(reopened.getByText('This session’s worktree is missing from the machine’s checkout list.')).toBeVisible();
  await expect(reopened.locator('article')).toHaveCount(2);
  await expect(remoteTile).toBeVisible();
  await page.getByRole('checkbox', { name: 'Show worktrees separately' }).uncheck();
  await expect(local.locator('.arena-group')).toHaveCount(2);
  await expect(local.getByRole('region', { name: project.name, exact: true }).locator('article')).toHaveCount(2);
});

test('opening and renaming an attached worktree uses the executor’s project and checkout catalogs', async ({ page, request }) => {
  const { snapshot, owner, projects } = await projectFixture(request, [0]);
  const remoteId = crypto.randomUUID();
  const project = { ...projects[0], id: crypto.randomUUID(), name: 'Attached project',
    repositories: projects[0].repositories.map(binding => ({ ...binding, hostId: remoteId })) };
  const tree = { id: crypto.randomUUID(), name: 'feature', branch: 'topic', originCheckoutId: project.repositories[0].checkoutId, baseCommit: 'a'.repeat(40) };
  const checkout = { id: 'remote-worktree', name: 'Feature', relativePath: 'worktrees/feature', worktreeProjectId: project.id, worktree: tree };
  const remote = { ...structuredClone(owner), machine: { ...owner.machine, kind: 'remote' as const, id: remoteId, label: 'Attached executor' },
    projects: [], sessions: [], checkouts: [] };
  snapshot.machines.push(remote);
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.route(`**/api/machines/${remoteId}/projects`, route => route.fulfill({ json: { projects: [project] } }));
  await page.route(`**/api/machines/${remoteId}/checkouts`, route => route.fulfill({ json: { hostId: remoteId, checkouts: [checkout] } }));
  await page.route(`**/api/machines/${remoteId}/sessions?*`, route => route.fulfill({ json: { sessions: [] } }));
  const checkoutReads: string[] = [];
  await page.route(`**/api/machines/${remoteId}/repository/**`, route => {
    const url = new URL(route.request().url());
    checkoutReads.push(url.searchParams.get('checkoutId') ?? '');
    if (url.pathname.endsWith('/files')) return route.fulfill({ json: { directory: { path: '', entries: [{ name: 'remote-tree.txt', kind: 'file' }] } } });
    return route.fulfill({ json: { tree: { isRepository: true, branch: 'topic', files: [] } } });
  });
  await page.goto(`/?project=${project.id}&worktree=${tree.id}&machine=${remoteId}`);
  const files = page.getByRole('complementary', { name: 'Files', exact: true });
  await expect(files.getByRole('button', { name: 'remote-tree.txt', exact: true })).toBeVisible();
  await page.reload();
  await expect(files.getByRole('button', { name: 'remote-tree.txt', exact: true })).toBeVisible();
  expect(new Set(checkoutReads)).toEqual(new Set([checkout.id]));

  const renamePath = `/api/machines/${remoteId}/projects/${project.id}/worktrees/${tree.id}`;
  const name = 'Shared feature development';
  await page.route(`**${renamePath}`, async route => {
    expect(route.request().method()).toBe('PATCH');
    expect(route.request().postDataJSON()).toEqual({ name, expectedName: tree.name });
    tree.name = name;
    await route.fulfill({ json: { name } });
  });
  Object.assign(remote, { projects: [project], checkouts: [checkout] });
  await page.goto('/arena');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('checkbox', { name: 'Show worktrees separately' }).check();
  await page.getByRole('button', { name: 'Project actions for Attached project · Worktree feature' }).click();
  await page.getByRole('menuitem', { name: 'Rename worktree' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename worktree' });
  await dialog.getByLabel('Worktree name').fill(name);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('link', { name: `Open project Attached project · Worktree ${name}` }))
    .toHaveAttribute('href', `/?project=${project.id}&worktree=${tree.id}&machine=${remoteId}`);
});
