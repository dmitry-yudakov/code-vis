import { startWithMessage } from './first-message';
import { sessionTab, selectedSessionId } from './session-tabs';
import { selectWorkspaceView, showSessionSettings } from './workspace-navigation';
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';

const WORKSPACE_NAME = `E2E workspace ${Date.now()}`;

test.afterEach(async ({ request }) => {
  const discovery = await request.get('/api/agent/runs');
  const active = (await discovery.json() as { active?: Array<{ runId: string }> }).active || [];
  await Promise.all(active.map((run) => request.post('/api/agent/cancel', { data: { runId: run.runId } })));
  await expect.poll(async () => {
    const response = await request.get('/api/agent/runs');
    return ((await response.json() as { active?: unknown[] }).active || []).length;
  }, { timeout: 10_000 }).toBe(0);
});

async function startSession(page: Page) {
  await expect(page.locator('.new-session-menu > button')).toBeVisible();
  const openViews = page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab');
  const before = await openViews.count();
  // Toasts sit under the header's menus, so none can cover Start session.
  await page.locator('.new-session-menu > button').click();
  await page.getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review the current checkout.');
  await expect(openViews).toHaveCount(before + 1);
  // The conversation is already open, so its composer can be typed into before the new session
  // replaces the old one. The menu closes once creation has been applied.
  await expect(page.locator('.new-session-menu > button[aria-expanded="true"]')).toHaveCount(0);
}

/** A toast in the Notifications stack, found by its text. */
function toast(page: Page, text: string | RegExp) {
  return page.getByRole('region', { name: 'Notifications' }).locator('.toast').filter({ hasText: text });
}

/** The header's Conversation layout icon; while it is closed its name adds approvals or unread. */
function conversationToggle(page: Page) {
  return page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: /^(Conversation|Chat)/ });
}

async function ensureConversationOpen(page: Page) {
  // The toggle appears after session loading. Inspecting the pane before that can race the
  // restored layout, then click an already-open conversation closed.
  await expect(conversationToggle(page)).toBeVisible();
  if (!await page.getByRole('complementary', { name: 'Conversation' }).count()) await conversationToggle(page).click();
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toBeVisible();
}

async function showCanvas(page: Page) {
  const toggle = page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Canvas', exact: true });
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
}

function sessionAgents(page: Page) {
  return page.getByRole('button', { name: 'Session agents', exact: true });
}

async function selectAgent(page: Page, role: string) {
  await sessionAgents(page).click();
  await page.locator('.desktop-picker-paper:visible .participant-row').getByRole('button').filter({ hasText: role }).click();
}

async function reviewerHandoff(page: Page) {
  await sessionAgents(page).click();
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: /Review this → @Claude Reviewer/ }).click();
}

async function expectSelectedMain(page: Page) {
  await sessionAgents(page).click();
  await expect(page.locator('.desktop-picker-paper:visible .participant-row button[aria-pressed="true"]')).toContainText('Main');
  await page.keyboard.press('Escape');
}

async function openConversation(page: Page) {
  await expect(conversationToggle(page)).toHaveAttribute('aria-pressed', 'false');
  await conversationToggle(page).click();
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toBeVisible();
}

async function closeConversation(page: Page) {
  await expect(conversationToggle(page)).toHaveAttribute('aria-pressed', 'true');
  await conversationToggle(page).click();
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toHaveCount(0);
}

async function createWorkspace(page: Page) {
  await createNamedProject(page, WORKSPACE_NAME);
}

async function createNamedProject(page: Page, name: string) {
  await page.locator('.project-search-trigger').click();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('textbox', { name: 'Project name' }).fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('.project-search-trigger')).toContainText(name);
}

/** The composer's mode picker shows the mode; its accessible name adds the mode's hint. */
function modePicker(scope: Page | Locator) {
  return scope.getByLabel(/^Mode: /);
}

async function chooseMode(scope: Page | Locator, name: 'Ask' | 'Plan' | 'Agent' | 'Auto') {
  const page = 'page' in scope ? scope.page() : scope;
  await modePicker(scope).click();
  await page.getByRole('radiogroup', { name: 'Agent mode' }).getByRole('radio', { name, exact: true }).click();
  await expect(modePicker(scope)).toHaveText(name);
}

/** The activity bar: the session's side-panel views, the Arena and Inbox links, and More. */
function activityBar(page: Page) {
  return page.getByRole('navigation', { name: 'Views' });
}

function activityView(page: Page, name: 'Repository' | 'History' | 'Reports') {
  return activityBar(page).getByRole('button', { name: new RegExp(`^${name}`) });
}

/** Theme and export live in More, the activity bar's gear, which stays open until toggled again. */
async function fromMoreMenu(page: Page, name: string) {
  const menu = page.locator('.more-menu');
  await menu.locator(':scope > button').click();
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name, exact: true }).click();
  await menu.locator(':scope > button').click();
}

/** The side panel starts closed unless the session has no repository yet. */
async function openRepositoryPanel(page: Page) {
  const changes = activityView(page, 'Repository');
  if (await changes.getAttribute('aria-pressed') !== 'true') await changes.click();
}

async function attachRepository(page: Page, name: string) {
  await openRepositoryPanel(page);
  const manager = page.getByRole('region', { name: 'Session repositories' });
  if (!await manager.isVisible()) await page.getByRole('button', { name: 'Manage repositories', exact: true }).click();
  const firstRepository = !await manager.locator('.repository-binding').count();
  await manager.getByRole('combobox', { name: 'Repository to add' }).selectOption({ label: name });
  await manager.getByRole('button', { name: 'Add', exact: true }).click();
  // Attaching the first repository replaces the inline form with the compact control.
  if (firstRepository) {
    await expect(page.getByRole('button', { name: 'Manage repositories', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Manage repositories', exact: true }).click();
  }
  await expect(manager.locator('.repository-binding').filter({ hasText: name })).toHaveCount(1);
}

async function ensureRepository(page: Page) {
  await openRepositoryPanel(page);
  const manager = page.getByRole('region', { name: 'Session repositories' });
  if (await manager.isVisible() && !await manager.locator('.repository-binding').count()) await attachRepository(page, 'alpha');
}

async function persistedSpatialLayout(page: Page) {
  return page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('code-ai:device:v1:workspace') || '{}') as {
      scopes?: Record<string, { views?: Record<string, {
        surface?: string;
        activeDiagramId?: string;
        spatial?: unknown;
      }> }>;
    };
    const view = Object.values(stored.scopes || {}).flatMap((scope) => Object.values(scope.views || {}))
      .find((candidate) => candidate.surface === 'spatial');
    return view ? { activeDiagramId: view.activeDiagramId, surface: view.surface, spatial: view.spatial } : null;
  });
}

test('creates, annotates, revises, restores, and exports a canvas session', async ({ page }) => {
  const externalFontRequests: string[] = [];
  page.on('request', (request) => {
    const host = new URL(request.url()).hostname;
    if (host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com') externalFontRequests.push(request.url());
  });
  await page.goto('/?project=none');
  await expect(page.getByRole('heading', { name: 'Good ideas start here.', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe('loaded');
  const fontVariables = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    return ['--font-geist', '--font-geist-mono', '--font-archivo']
      .map((name) => styles.getPropertyValue(name).trim());
  });
  expect(fontVariables.every(Boolean)).toBe(true);
  expect(externalFontRequests).toEqual([]);
  await createWorkspace(page);
  await startSession(page);
  await attachRepository(page, 'packages/deep-app');
  await attachRepository(page, 'alpha');
  await attachRepository(page, 'beta');
  const repositoryManager = page.getByRole('region', { name: 'Session repositories' });
  await expect(repositoryManager.locator('.repository-binding')).toHaveCount(3);
  await repositoryManager.getByRole('button', { name: 'Move beta up' }).dblclick();
  await expect(repositoryManager.locator('.repository-binding strong')).toHaveText([
    'beta', 'packages/deep-app', 'alpha',
  ]);
  await showCanvas(page);

  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await expect(conversation).toBeVisible();

  const composer = page.getByPlaceholder(/Ask anything about this project/);
  await composer.fill('Draw a simple architecture');
  await page.getByRole('button', { name: 'Send' }).click();
  // Tool activity stays in the same chronological rows when the turn finishes.
  const timeline = conversation.getByLabel('Turn activity', { exact: true });
  await expect(timeline).toBeVisible();
  await expect(timeline).toContainText('Read · README.md');
  await expect(timeline).toContainText('Grep · architecture in src');
  await expect(page.locator('.run-ribbon')).toHaveClass(/working/);
  await expect(page.locator('.run-ribbon-tick')).not.toHaveCount(0);
  await expect(page.locator('.diagram-canvas-shell')).toBeVisible();
  await expect(timeline.locator('.activity-tool')).toHaveCount(4);
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/);
  await expect(page.locator('.run-ribbon-tick')).toHaveCount(0);
  await expect(page.locator('.mermaid-layer svg')).toBeVisible();
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Diagram 1');
  // An unannotated canvas states its identity and nothing else — a "0 marks" count is noise.
  await expect(page.locator('.canvas-titleblock')).not.toContainText('mark');
  await expect(page.locator('.app-header')).toHaveCSS('height', '48px');

  // At desktop width both panels are real columns, and Fit targets the unobstructed canvas rect.
  await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-2/);
  const repository = page.getByRole('complementary', { name: 'Repository' });
  const [repositoryBox, canvasBox, conversationBox] = await Promise.all([
    repository.boundingBox(),
    page.locator('.canvas-workspace').boundingBox(),
    conversation.boundingBox(),
  ]);
  expect(repositoryBox).not.toBeNull();
  expect(canvasBox).not.toBeNull();
  expect(conversationBox).not.toBeNull();
  expect(repositoryBox!.x + repositoryBox!.width).toBeLessThanOrEqual(canvasBox!.x + 1);
  expect(canvasBox!.x + canvasBox!.width).toBeLessThanOrEqual(conversationBox!.x + 1);
  await page.getByRole('button', { name: 'Fit' }).click();
  const fitted = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('.canvas-stage')!;
    const diagram = document.querySelector<HTMLElement>('.mermaid-layer')!;
    const stageBox = stage.getBoundingClientRect();
    const diagramBox = diagram.getBoundingClientRect();
    const styles = getComputedStyle(stage);
    const inset = (name: string) => Number.parseFloat(styles.getPropertyValue(name)) || 0;
    const visible = {
      left: stageBox.left + inset('--canvas-inset-left'),
      right: stageBox.right - inset('--canvas-inset-right'),
      top: stageBox.top + inset('--canvas-inset-top'),
      bottom: stageBox.bottom - inset('--canvas-inset-bottom'),
    };
    return {
      inside: diagramBox.left >= visible.left && diagramBox.right <= visible.right
        && diagramBox.top >= visible.top && diagramBox.bottom <= visible.bottom,
      centerDeltaX: Math.abs((diagramBox.left + diagramBox.right) / 2 - (visible.left + visible.right) / 2),
      centerDeltaY: Math.abs((diagramBox.top + diagramBox.bottom) / 2 - (visible.top + visible.bottom) / 2),
    };
  });
  expect(fitted.inside).toBe(true);
  expect(fitted.centerDeltaX).toBeLessThan(2);
  expect(fitted.centerDeltaY).toBeLessThan(2);

  const repositorySeparator = page.getByRole('separator', { name: 'Resize repository panel' });
  const repositoryWidth = Number(await repositorySeparator.getAttribute('aria-valuenow'));
  await repositorySeparator.press('ArrowRight');
  await expect(repositorySeparator).toHaveAttribute('aria-valuenow', String(repositoryWidth + 8));
  await expect.poll(() => page.evaluate(() => localStorage.getItem('code-ai:panel-widths'))).toContain(`"repositoryWidth":${repositoryWidth + 8}`);

  // The canvas keeps every pixel for the diagram; the composer lives in the drawer.
  await closeConversation(page);
  await expect(page.locator('.instruction-composer')).toHaveCount(0);

  await page.getByRole('button', { name: 'Pen (P)' }).click();
  const ink = page.locator('svg.ink-layer');
  const box = await ink.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width * .3, box!.y + box!.height * .35);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * .55, box!.y + box!.height * .55, { steps: 8 });
  await page.mouse.up();
  await openConversation(page);
  await expect(page.locator('.attachment-chip')).toContainText('1 mark');
  await closeConversation(page);

  await page.getByRole('button', { name: 'Maximize Canvas' }).click();
  await expect(page.locator('.app-shell')).toHaveClass(/maximized-canvas/);
  await expect(repository).toBeHidden();
  await page.getByRole('button', { name: 'Restore layout' }).click();
  await openConversation(page);
  const revisionComposer = page.getByPlaceholder(/Ask about or revise/);
  await revisionComposer.fill('Revise it with a context step');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('button', { name: /Previous version/ })).toBeVisible();
  await expect(conversation.locator('.attachment-chip')).toContainText('Active diagram included');
  // Artifact ordinals are response-local; the titleblock deliberately renders the stored field
  // rather than inventing a separate global revision number.
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Diagram 1');
  await expect(page.locator('.canvas-titleblock')).toContainText('derived from Diagram 1');
  await page.getByPlaceholder(/Ask about or revise/).fill('Show two alternatives');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Diagram 1');
  await expect(toast(page, '2 diagram results')).toHaveAttribute('data-tone', 'info');
  await expect(page.locator('.diagram-card')).toHaveCount(4);
  await expect(page.locator('.diagram-card-svg svg')).toHaveCount(4);
  await closeConversation(page);

  await activityView(page, 'History').click();
  await expect(activityView(page, 'History')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.navigator-item')).toHaveCount(4);
  // Every entry carries a picture of its canvas; the diagrams in view have rendered theirs.
  await expect(page.locator('.navigator-item .canvas-thumbnail')).toHaveCount(4);
  await expect(page.locator('.canvas-thumbnail [data-mermaid-theme] svg').first()).toBeVisible();
  // A second press on the shown view closes the side panel.
  await activityView(page, 'History').click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toBeHidden();
  await expect(activityView(page, 'History')).toHaveAttribute('aria-pressed', 'false');

  await page.reload();
  await expect(page.locator('.diagram-canvas-shell')).toBeVisible();
  // Focused canvas is persisted device state, so reload keeps the revision we were viewing.
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Diagram 1');
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('code-ai:web2:v1:')))).toEqual([]);

  // A separate browser context hydrates the same committed host session from its URL.
  const secondContext = await page.context().browser()!.newContext();
  const secondPage = await secondContext.newPage();
  await secondPage.goto(page.url());
  await expect(secondPage.locator('.canvas-titleblock strong')).toHaveText('Diagram 2');
  await secondContext.close();

  const downloadPromise = page.waitForEvent('download');
  await fromMoreMenu(page, 'Export session');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^codeai-.*\.json$/);

  await page.screenshot({ path: 'test-results/codeai-canvas.png', fullPage: true });
});

test('keeps a repository-free loose session usable and durable', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  const manager = page.getByRole('region', { name: 'Session repositories' });
  await expect(manager).toContainText('Attach a repository to enable agent turns');
  await closeConversation(page);
  await page.getByRole('button', { name: /Start a sketch/ }).click();
  await expect(page.locator('.sketch-sheet')).toBeVisible();
  const fallbackNotice = page.getByRole('button', { name: 'Dismiss notification' }).first();
  if (await fallbackNotice.isVisible()) await fallbackNotice.click();

  await openConversation(page);
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill('Try without a repository');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(toast(page, 'Attach a repository and make it primary')).toHaveAttribute('data-tone', 'warning');
  await expect(page.locator('.chat-message.user')).toHaveCount(0);

  await page.reload();
  await page.locator('.project-search-trigger').click();
  await page.getByRole('option', { name: /No project.*Loose sessions/ }).click();
  await expect(page.locator('.sketch-sheet')).toBeVisible();
});

test('loads the bounded spatial room on demand and restores its device-only layout', async ({ page }) => {
  const name = `E2E spatial ${Date.now()}`;
  const scripts: string[] = [];
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(request.url());
    if (request.url().startsWith('http') && new URL(request.url()).hostname !== '127.0.0.1') externalRequests.push(request.url());
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?project=none');
  await createNamedProject(page, name);
  await startSession(page);
  await ensureRepository(page);
  await showCanvas(page);

  const composer = page.getByPlaceholder(/Ask anything about this project/);
  await composer.fill('Spatial fixture');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.diagram-card')).toHaveCount(8);
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/);
  await closeConversation(page);

  for (let ordinal = 1; ordinal <= 5; ordinal += 1) {
    await ensureConversationOpen(page);
    await page.getByRole('button', { name: 'Attach', exact: true }).click();
    await page.getByRole('menuitem', { name: 'New sketch', exact: true }).click();
    await expect(page.locator('.canvas-titleblock strong')).toHaveText(`Sketch ${ordinal}`);
  }
  await activityView(page, 'History').click();
  const badDiagram = page.locator('.navigator-item').filter({ hasText: 'Diagram 4' });
  // A diagram Mermaid cannot render keeps its kind mark instead of an empty frame.
  await expect(badDiagram.locator('.canvas-thumbnail-mark')).toBeVisible();
  await badDiagram.locator('.navigator-select').click();
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Diagram 4');
  const fixtureNotice = page.getByRole('button', { name: 'Dismiss notification' }).first();
  if (await fixtureNotice.isVisible()) await fixtureNotice.click();

  const scriptsBeforeEntry = [...scripts];
  expect(await page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__)).toBeUndefined();
  await page.getByRole('button', { name: 'Spatial', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Spatial canvas projection' })).toBeVisible();
  const panelList = page.getByRole('listbox', { name: 'Panels in chronological room order' });
  await expect(panelList).toBeVisible();
  await expect(panelList.getByRole('option')).toHaveCount(12);
  await expect(page.locator('.spatial-omitted')).toContainText('1 older target is omitted');
  await expect(panelList.getByRole('option', { name: /Diagram 4/ })).toContainText('Preview error');
  expect(await page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__?.moduleEvaluations)).toBe(1);
  expect(scripts.slice(scriptsBeforeEntry.length).some((url) => url.includes('/_next/static/chunks/'))).toBe(true);
  expect(externalRequests).toEqual([]);

  const readyOption = panelList.getByRole('option', { name: /Sketch 5/ });
  await readyOption.click();
  await expect(readyOption).toHaveAttribute('aria-selected', 'true');
  await panelList.focus();
  await panelList.press('ArrowUp');
  await expect(readyOption).toHaveAttribute('aria-selected', 'false');
  await panelList.press('Enter');
  await readyOption.click();
  await page.getByRole('button', { name: 'Focus selected' }).click();
  for (const cameraControl of [
    'Orbit left', 'Orbit right', 'Orbit up', 'Orbit down', 'Pan left', 'Pan right',
    'Pan up', 'Pan down', 'Dolly in', 'Dolly out',
  ]) await page.getByRole('button', { name: cameraControl, exact: true }).click();
  await page.getByRole('checkbox', { name: 'Arrange selected panel' }).check();
  for (const panelControl of [
    'Left', 'Right', 'Up', 'Down', 'Forward', 'Back', 'Rotate left', 'Rotate right',
  ]) await page.getByRole('button', { name: panelControl, exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('code-ai:device:v1:workspace'))).toContain('"surface":"spatial"');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('code-ai:device:v1:workspace'))).toContain('"placements"');

  await expect.poll(() => page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__?.objectUrls)).toBe(0);
  await expect.poll(async () => {
    const before = await page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__!.frames);
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__!.frames);
    return after - before;
  }).toBe(0);
  const live = await page.evaluate(() => ({ ...window.__CODEAI_SPATIAL_INSTRUMENTATION__! }));
  expect(live.textures).toBeGreaterThan(0);
  expect(live.logicalTexturePixels).toBeLessThanOrEqual(16_000_000);

  const layoutBeforeTheme = await page.evaluate(() => localStorage.getItem('code-ai:device:v1:workspace'));
  const failureId = await readyOption.getAttribute('data-canvas-id');
  await page.evaluate((id) => { window.__CODEAI_SPATIAL_TEST__ = { failTextureId: id || undefined }; }, failureId);
  await fromMoreMenu(page, 'Dark');
  await expect(readyOption).toContainText('Preview error');
  await expect.poll(() => page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__?.objectUrls)).toBe(0);
  const layoutAfterTheme = await page.evaluate(() => localStorage.getItem('code-ai:device:v1:workspace'));
  expect(layoutAfterTheme).toBe(layoutBeforeTheme);
  await page.evaluate(() => { window.__CODEAI_SPATIAL_TEST__ = {}; });

  await page.getByRole('button', { name: 'Maximize Canvas', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Repository' })).toBeHidden();
  await page.getByRole('button', { name: 'Restore layout' }).click();
  await page.getByRole('button', { name: 'Open in Flat' }).click();
  await expect(page.locator('.sketch-sheet')).toBeVisible();
  await page.getByRole('button', { name: 'Spatial', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Spatial canvas projection' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('region', { name: 'Spatial canvas projection' })).toBeVisible();
  await expect(page.getByRole('option', { name: /Sketch 5/ })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__?.textures || 0)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Reset room' }).click();
  await expect.poll(() => page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('code-ai:device:v1:workspace') || '{}') as {
      scopes?: Record<string, { views?: Record<string, { surface?: string; spatial?: { camera?: unknown; placements?: Record<string, unknown> } }> }>;
    };
    const spatialView = Object.values(stored.scopes || {}).flatMap((scope) => Object.values(scope.views || {}))
      .find((view) => view.surface === 'spatial');
    return spatialView?.spatial;
  })).toEqual({ placements: {} });
  await page.locator('.spatial-viewport canvas').dispatchEvent('webglcontextlost');
  await expect(page.locator('.spatial-fallback')).toContainText('WebGL context was lost');
  await page.getByRole('button', { name: 'Return to Flat' }).click();
  await expect(page.locator('.sketch-sheet')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__?.textures || 0)).toBe(0);
  await expect.poll(() => page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__?.materials || 0)).toBe(0);
  await expect.poll(() => page.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__?.geometries || 0)).toBe(0);

  await page.evaluate(() => { window.__CODEAI_SPATIAL_TEST__ = { forceUnsupported: true }; });
  await page.getByRole('button', { name: 'Spatial', exact: true }).click();
  await expect(page.locator('.spatial-fallback')).toContainText('does not provide a usable WebGL context');
  await page.getByRole('button', { name: 'Return to Flat' }).click();
  await expect(page.locator('.sketch-sheet')).toBeVisible();

  const secondContext = await page.context().browser()!.newContext();
  const secondPage = await secondContext.newPage();
  await secondPage.goto(page.url());
  await expect(secondPage.getByRole('button', { name: 'Flat', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await secondPage.evaluate(() => window.__CODEAI_SPATIAL_INSTRUMENTATION__)).toBeUndefined();
  let abortedSpatialChunk = false;
  await secondPage.route('**/_next/static/chunks/**', async (route) => {
    abortedSpatialChunk = true;
    await route.abort();
  });
  await secondPage.getByRole('button', { name: 'Spatial', exact: true }).click();
  await expect(secondPage.locator('.spatial-fallback')).toContainText('Spatial is unavailable');
  expect(abortedSpatialChunk).toBe(true);
  await secondPage.unroute('**/_next/static/chunks/**');
  await secondPage.getByRole('button', { name: 'Return to Flat' }).click();
  await expect(secondPage.locator('.sketch-sheet')).toBeVisible();
  await secondContext.close();
});

test('enters and cleans up the immersive workspace through an injectable XR adapter', async ({ page }) => {
  await page.addInitScript(() => {
    type TestWindow = Window & {
      __CODEAI_XR_PROBE_COUNT__?: number;
      __CODEAI_END_XR__?: () => void;
    };
    const scope = window as TestWindow;
    const createSession = () => {
      const listeners = {
        end: new Set<() => void>(),
        visibilitychange: new Set<() => void>(),
        inputsourceschange: new Set<() => void>(),
      };
      let ended = false;
      const session = {
        visibilityState: 'visible' as const,
        async end() {
          if (ended) return;
          ended = true;
          for (const listener of listeners.end) listener();
        },
        addEventListener(type: keyof typeof listeners, listener: () => void) { listeners[type].add(listener); },
        removeEventListener(type: keyof typeof listeners, listener: () => void) { listeners[type].delete(listener); },
      };
      scope.__CODEAI_END_XR__ = () => { for (const listener of listeners.end) listener(); };
      return session;
    };
    scope.__CODEAI_XR_PROBE_COUNT__ = 0;
    window.__CODEAI_XR_TEST__ = {
      adapter: {
        async isSessionSupported() {
          scope.__CODEAI_XR_PROBE_COUNT__ = (scope.__CODEAI_XR_PROBE_COUNT__ || 0) + 1;
          return true;
        },
        async enterVR() { return createSession(); },
      },
    };
  });

  const response = await page.goto('/?project=none');
  expect(response?.headers()['permissions-policy']).toBe('xr-spatial-tracking=(self)');
  await createNamedProject(page, `E2E immersive ${Date.now()}`);
  await startSession(page);
  await ensureRepository(page);
  await showCanvas(page);

  const prompts = ['Spatial fixture', ...Array.from({ length: 6 }, (_, index) => `XR history ${index + 1}`)];
  for (const prompt of prompts) {
    await ensureConversationOpen(page);
    await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill(prompt);
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.run-ribbon')).toHaveClass(/idle/, { timeout: 12_000 });
  }
  await closeConversation(page);
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Diagram 1');

  await expect(page.getByRole('button', { name: 'Enter VR', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Enter VR', exact: true }).click();
  const controls = page.getByRole('group', { name: 'Immersive workspace controls' });
  await expect(controls).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__?.sessionActive)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__?.logicalTexturePixels || 0)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__!.logicalTexturePixels)).toBeLessThanOrEqual(5_592_405);

  const activeBeforeNavigation = await page.locator('.canvas-titleblock strong').textContent();
  await controls.getByRole('button', { name: 'Previous canvas' }).click();
  await expect(page.locator('.canvas-titleblock strong')).not.toHaveText(activeBeforeNavigation!);
  await controls.getByRole('button', { name: 'Next canvas' }).click();
  await expect(page.locator('.canvas-titleblock strong')).toHaveText(activeBeforeNavigation!);
  await controls.getByRole('button', { name: 'Larger', exact: true }).click();
  await controls.getByRole('button', { name: 'Reset view' }).click();
  await controls.getByRole('button', { name: 'Smaller', exact: true }).click();
  await expect(controls.getByRole('button', { name: 'Older' })).toBeEnabled();
  await controls.getByRole('button', { name: 'Older' }).click();
  await expect(controls.getByRole('button', { name: 'Newer' })).toBeEnabled();

  await controls.locator('[data-immersive-action="panel:conversation:focus"]').click();
  const immersiveLayoutBeforeStream = await page.evaluate(() => localStorage.getItem('code-ai:device:v1:immersive-layout'));
  await openConversation(page);
  const immersiveComposer = page.getByRole('complementary', { name: 'Conversation' }).locator('textarea');
  await immersiveComposer.fill('Live immersive update');
  await page.getByRole('complementary', { name: 'Conversation' }).getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/, { timeout: 12_000 });
  await expect(controls).toContainText('New activity');
  expect(await page.evaluate(() => localStorage.getItem('code-ai:device:v1:immersive-layout'))).toBe(immersiveLayoutBeforeStream);
  await controls.locator('[data-immersive-action="conversation:latest"]').click();
  await expect(controls).not.toContainText('New activity');
  await closeConversation(page);

  const layoutBeforeExit = await persistedSpatialLayout(page);
  await page.evaluate(() => (window as Window & { __CODEAI_END_XR__?: () => void }).__CODEAI_END_XR__?.());
  await expect(page.getByRole('button', { name: 'Enter VR', exact: true })).toBeEnabled();
  await expect.poll(() => page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__?.sessionActive)).toBe(false);
  await expect.poll(() => page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__?.liveResources || 0)).toBe(0);
  await expect.poll(() => page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__?.logicalTexturePixels || 0)).toBe(0);
  expect(await persistedSpatialLayout(page)).toEqual(layoutBeforeExit);
  await expect.poll(async () => {
    const before = await page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__!.frames);
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__!.frames);
    return after - before;
  }).toBe(0);

  await page.getByRole('button', { name: 'Enter VR', exact: true }).click();
  await expect(controls).toBeVisible();
  await controls.getByRole('button', { name: 'Exit VR' }).click();
  await expect(page.getByRole('button', { name: 'Enter VR', exact: true })).toBeEnabled();
  await expect.poll(() => page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__?.sessionActive)).toBe(false);
  await expect.poll(() => page.evaluate(() => window.__CODEAI_IMMERSIVE_INSTRUMENTATION__?.liveResources || 0)).toBe(0);
  expect(await persistedSpatialLayout(page)).toEqual(layoutBeforeExit);
});

test('keeps multiple session views and their device layout usable during background work', async ({ page }) => {
  await page.goto('/?project=none');
  await expect(page.locator('.new-session-menu > button')).toBeVisible();
  await createNamedProject(page, `Background views ${Date.now()}`);
  await startSession(page);
  const firstConversation = page.getByRole('complementary', { name: 'Conversation' });
  await firstConversation.locator('textarea').fill('first view draft');

  await startSession(page);
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(2);
  expect(await page.locator('[role="tablist"] > *').evaluateAll((children) => (
    children.map((child) => child.getAttribute('role'))
  ))).toEqual(['tab', 'tab']);
  await ensureRepository(page);
  const secondConversation = page.getByRole('complementary', { name: 'Conversation' });
  await secondConversation.locator('textarea').fill('Wait for reload cancellation.');
  await secondConversation.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.workspace-tab').nth(1)).toHaveClass(/working/);
  await expect(page.locator('.turn-activity')).toContainText('Read · README.md');

  await page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab').nth(0).click();
  const backgroundConversation = page.getByRole('complementary', { name: 'Conversation' });
  await expect(backgroundConversation.locator('textarea')).toHaveValue('first view draft');
  await backgroundConversation.locator('textarea').fill('first view draft, edited while another turn runs');
  await expect(backgroundConversation.getByRole('button', { name: 'Send' })).toBeEnabled();
  await closeConversation(page);
  await page.getByRole('button', { name: /Start a sketch/ }).click();
  await expect(page.locator('.sketch-sheet')).toBeVisible();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  const firstViewZoom = await page.locator('.canvas-controls > span').first().textContent();
  expect(firstViewZoom).toMatch(/%$/);

  // Recovery is host-wide: the running second view reattaches even though the first view owns
  // device focus at reload, and that focus plus its camera remain intact.
  await page.reload();
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab').nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.workspace-tab').nth(1)).toHaveClass(/working/);
  await expect(page.locator('.canvas-controls > span').first()).toHaveText(firstViewZoom!);

  await page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab').nth(1).click();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(toast(page, 'cancelled')).toHaveAttribute('data-tone', 'info');
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill('second view draft');

  await page.reload();
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('complementary', { name: 'Conversation' }).locator('textarea')).toHaveValue('second view draft');
  await page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab').nth(0).click();
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toHaveCount(0);
  await openConversation(page);
  await expect(page.getByRole('complementary', { name: 'Conversation' }).locator('textarea')).toHaveValue('first view draft, edited while another turn runs');
  await expect(page.locator('.canvas-controls > span').first()).toHaveText(firstViewZoom!);
  await page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab').nth(0).press('Delete');
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab', { selected: true })).toBeFocused();
});

test('runs two turns, queues a third, and recovers background approval and promotion', async ({ page }) => {
  await page.goto('/?project=none');
  await createNamedProject(page, `Concurrent workspace ${Date.now()}`);

  await startSession(page);
  await attachRepository(page, 'beta');
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill('Concurrent slot one');
  await page.getByRole('button', { name: 'Send' }).click();

  await startSession(page);
  await attachRepository(page, 'packages/deep-app');
  await page.getByRole('button', { name: 'Make packages/deep-app primary' }).click();
  await chooseMode(page, 'Agent');
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill('Request an edit approval');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('region', { name: 'Pending approvals', exact: true })).toBeVisible();

  await startSession(page);
  await attachRepository(page, 'alpha');
  await page.getByRole('button', { name: 'Make alpha primary' }).click();
  // A new session starts in the last mode chosen, Agent here; this slot is a read-only turn.
  await chooseMode(page, 'Ask');
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill('Concurrent slot three');
  await page.getByRole('button', { name: 'Send' }).click();

  const tabs = page.locator('.workspace-tab');
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(0)).toHaveClass(/working/);
  await expect(tabs.nth(1)).toHaveClass(/awaiting-approval/);
  await expect(tabs.nth(2)).toHaveClass(/queued/);
  await expect(tabs.nth(2)).toHaveAttribute('aria-label', /Queued · position 1/);
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();

  await page.reload();
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(0)).toHaveClass(/working/);
  await expect(tabs.nth(1)).toHaveClass(/awaiting-approval/);
  await expect(tabs.nth(2)).toHaveClass(/queued/);

  await tabs.nth(1).click();
  await expect(page.getByRole('region', { name: 'Pending approvals', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Allow once', exact: true }).click();
  await expect(tabs.nth(2)).toHaveClass(/working/);
  await expect(tabs.nth(2)).not.toHaveClass(/queued/);

  // Clean up both delayed fixture processes; cancellation is explicit and scoped by focused run.
  if (await tabs.nth(0).evaluate((tab) => tab.classList.contains('working'))) {
    await tabs.nth(0).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await tabs.nth(2).click();
  if (await page.getByRole('button', { name: 'Cancel', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await expect(tabs.nth(2)).not.toHaveClass(/working/);
});

test('routes Arena views through browser history without remounting the shell', async ({ page, request }) => {
  await page.goto('/?project=none');
  await expect(page.locator('.app-shell')).toBeVisible();
  await page.locator('.app-shell').evaluate((shell) => { shell.setAttribute('data-route-sentinel', 'preserved'); });

  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  const arena = page.getByRole('main', { name: 'Arena' });
  await expect(page).toHaveURL(/\/arena$/);
  await expect(page).toHaveTitle('Arena — CodeAI');
  await expect(arena.getByRole('tab', { name: /Active/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.app-shell')).toHaveAttribute('data-route-sentinel', 'preserved');

  await arena.getByRole('tab', { name: /Inbox/ }).click();
  await expect(page).toHaveURL(/\/arena\/inbox$/);
  await expect(page).toHaveTitle('Inbox — CodeAI');
  await arena.getByRole('tab', { name: /Archived/ }).click();
  await expect(page).toHaveURL(/\/arena\/archived$/);
  await expect(page).toHaveTitle('Archived sessions — CodeAI');

  await page.goBack();
  await expect(page).toHaveURL(/\/arena\/inbox$/);
  await expect(arena.getByRole('tab', { name: /Inbox/ })).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(page).toHaveURL(/\/arena$/);
  await expect(arena.getByRole('tab', { name: /Active/ })).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(page).toHaveURL(/\/\?(?:session|project)=/);
  await expect(page.getByRole('main', { name: 'Arena' })).toHaveCount(0);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-route-sentinel', 'preserved');

  await page.goForward();
  await expect(page).toHaveURL(/\/arena$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/arena\/inbox$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/arena\/archived$/);

  await page.goto('/arena/archived');
  await expect(page.getByRole('main', { name: 'Arena' }).getByRole('tab', { name: /Archived/ }))
    .toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(page).toHaveURL(/\/arena\/archived$/);
  await expect(page).toHaveTitle('Archived sessions — CodeAI');
  await expect(page.getByRole('main', { name: 'Arena' }).getByRole('tab', { name: /Archived/ }))
    .toHaveAttribute('aria-selected', 'true');

  expect((await request.get('/arena/not-a-view')).status()).toBe(404);
});

test('orchestrates cross-project attention, archives from the Inbox, and starts configured work from the Arena', async ({ page, request }) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });
  const alphaProject = `Arena Alpha ${Date.now()}`;
  const betaProject = `Arena Beta ${Date.now()}`;
  await page.goto('/?project=none');

  await createNamedProject(page, alphaProject);
  await startSession(page);
  const alphaSessionId = await selectedSessionId(page);
  await attachRepository(page, 'alpha');

  await createNamedProject(page, betaProject);
  await startSession(page);
  await attachRepository(page, 'beta');

  await page.locator('.project-search-trigger').click();
  await page.getByRole('option', { name: new RegExp(alphaProject) }).click();
  const alphaConversation = page.getByRole('complementary', { name: 'Conversation' });
  await chooseMode(alphaConversation, 'Agent');
  await alphaConversation.locator('textarea').fill('Arena permission from Alpha');
  await alphaConversation.getByRole('button', { name: 'Send' }).click();
  await expect(alphaConversation.getByRole('region', { name: 'Pending approvals', exact: true })).toBeVisible();

  // Leave the blocked session. Project navigation stays available and its permission reaches the
  // host-wide Inbox without first reopening the owning project/session.
  await page.locator('.project-search-trigger').click();
  await page.getByRole('option', { name: new RegExp(betaProject) }).click();
  await expect(page.locator('.project-search-trigger')).toContainText(betaProject);
  const inbox = activityBar(page).getByRole('link', { name: /^Inbox/ });
  await expect(inbox).toHaveAccessibleName(/^Inbox, \d+ unread$/);
  await expect(inbox.locator('.activity-badge')).toBeVisible();
  await inbox.click();
  await expect(page).toHaveURL(/\/arena\/inbox$/);
  const arena = page.getByRole('main', { name: 'Arena' });
  await expect(arena).toBeVisible();
  const permissionItem = arena.locator('.arena-inbox-item:has(.arena-attention-kind.permission)').filter({ hasText: 'Arena permission from Alpha' });
  await expect(permissionItem).toContainText(alphaProject);
  await expect(permissionItem).toContainText('Edit: README.md');
  await expect(permissionItem.getByRole('link', { name: 'Open Arena permission from Alpha', exact: true })).toHaveAccessibleDescription(/Needs you.*Arena permission from Alpha.*Edit: README\.md/);
  await permissionItem.locator('strong').click();
  await expect(page).toHaveURL(/\/\?(?:session|project)=/);
  await expect(page.locator('.project-search-trigger')).toContainText(alphaProject);
  await expect(alphaConversation.getByRole('region', { name: 'Pending approvals', exact: true })).toBeVisible();
  await inbox.click();
  await expect(permissionItem).not.toHaveClass(/read/);
  await permissionItem.getByRole('button', { name: 'Allow' }).click();
  await expect(permissionItem).toHaveCount(0);
  await expect(page).toHaveURL(/\/arena\/inbox$/);

  const finishedItem = arena.locator('.arena-inbox-item').filter({ has: page.locator(`a[href="/?session=${alphaSessionId}"]`) }).filter({ hasText: 'Finished' });
  await expect(finishedItem).toBeVisible();
  await finishedItem.getByRole('button', { name: 'Mark read' }).click();
  await expect(finishedItem).toHaveClass(/read/);
  await expect(page).toHaveURL(/\/arena\/inbox$/);

  await finishedItem.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(finishedItem).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo archive' })).toBeVisible();
  expect(dialogs).toEqual([]);
  await page.getByRole('button', { name: 'Undo archive' }).click();
  await expect(finishedItem).toBeVisible();

  const openFinished = finishedItem.locator(`a[href="/?session=${alphaSessionId}"]`);
  await openFinished.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/\?(?:session|project)=/);
  await expect(page.locator('.project-search-trigger')).toContainText(alphaProject);
  await inbox.click();
  await expect(finishedItem).toHaveClass(/read/);

  await arena.getByRole('tab', { name: /Active/ }).click();
  await expect(page).toHaveURL(/\/arena$/);
  const alphaGroup = arena.getByRole('region', { name: alphaProject });
  const alphaCard = alphaGroup.locator(`a[href="/?session=${alphaSessionId}"]`);
  await expect(alphaCard).toContainText('Idle');
  await expect(alphaCard).toContainText('alpha');
  await expect(alphaCard).toContainText('Claude');

  // A failed refresh leaves the last good cards in place and offers a safe retry.
  let failArenaRefresh = true;
  await page.route('**/api/arena', async (route) => {
    if (failArenaRefresh) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Arena unavailable' }) });
    } else {
      await route.continue();
    }
  });
  await page.locator('.app-header').getByRole('button', { name: 'Refresh' }).click();
  await expect(arena.getByText(/Showing the last good overview/)).toBeVisible();
  await expect(alphaCard).toBeVisible();
  failArenaRefresh = false;
  await arena.getByRole('button', { name: 'Try again' }).click();
  await expect(arena.getByText(/Showing the last good overview/)).toHaveCount(0);
  await page.unroute('**/api/arena');

  // Starting from the overview chooses project/provider/mode, opens the resulting view, and does
  // not itself start a provider run.
  await page.locator('.app-header').getByRole('button', { name: 'New session', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New session', exact: true });
  await create.getByLabel('Project').selectOption({ label: betaProject });
  await create.getByRole('group', { name: 'Provider', exact: true }).getByRole('button', { name: 'Claude', exact: true }).click();
  await create.getByLabel('Mode', { exact: true }).selectOption('plan');
  await startWithMessage(page, 'Review this project.');
  await expect(page).toHaveURL(/\/\?(?:session|project)=/);
  await expect(page.locator('.project-search-trigger')).toContainText(betaProject);
  await expect(modePicker(page.getByRole('complementary', { name: 'Conversation' }))).toHaveText('Plan');
  await expect(page.locator('.chat-message')).toHaveCount(0);
  expect(((await (await request.get('/api/agent/runs')).json()) as { active: unknown[] }).active).toEqual([]);
});

test('archives and restores an idle session from the Arena', async ({ page, request }) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });
  const projectName = `Arena archive ${Date.now()}`;
  await page.goto('/?project=none');
  await createNamedProject(page, projectName);
  await startSession(page);
  const projects = (await (await request.get('/api/projects')).json()) as {
    projects: Array<{ id: string; name: string }>;
  };
  const projectId = projects.projects.find((project) => project.name === projectName)!.id;
  const catalog = (await (await request.get(`/api/sessions?projectId=${projectId}`)).json()) as {
    sessions: Array<{ id: string }>;
  };
  const archivedSessionId = catalog.sessions[0].id;

  const openTabs = page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab');
  await expect(openTabs).toHaveCount(1);
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  await expect(page).toHaveURL(/\/arena$/);
  const arena = page.getByRole('main', { name: 'Arena' });
  const active = arena.getByRole('tab', { name: /Active/ });
  await active.click();
  const project = arena.getByRole('region', { name: projectName });
  const card = project.locator('.arena-card');
  await expect(card).toHaveCount(1);

  await card.getByRole('button', { name: 'Archive session', exact: true }).click();
  await expect(project.locator('.arena-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo archive' })).toBeVisible();
  expect(dialogs).toEqual([]);
  expect(await page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('code-ai:device:v1:workspace') || '{}') as {
      scopes?: Record<string, { openSessionIds?: string[] }>;
    };
    return Object.values(stored.scopes || {}).flatMap((scope) => scope.openSessionIds || []);
  })).not.toContain(archivedSessionId);

  const archived = arena.getByRole('tab', { name: /Archived/ });
  await archived.click();
  await expect(page).toHaveURL(/\/arena\/archived$/);
  const archivedCard = arena.locator('.arena-card.archived').filter({ hasText: projectName });
  await expect(archivedCard).toContainText('Archived');
  await expect(archivedCard).toContainText('Claude');
  await archivedCard.getByRole('button', { name: 'Restore' }).click();
  await expect(archivedCard).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo archive' })).toHaveCount(0);

  await active.click();
  await expect(page).toHaveURL(/\/arena$/);
  const restoredProject = arena.getByRole('region', { name: projectName });
  await expect(restoredProject.locator('.arena-card')).toHaveCount(1);
  await restoredProject.getByRole('link', { name: /Open Session/ }).click();
  await expect(page).toHaveURL(/\/\?(?:session|project)=/);
  await expect(page.locator('.project-search-trigger')).toContainText(projectName);
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(1);
});

test('archives the open session from the More menu', async ({ page, request }) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });
  const projectName = `Menu archive ${Date.now()}`;
  await page.goto('/?project=none');
  await createNamedProject(page, projectName);
  await startSession(page);
  await startSession(page);
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(2);
  const projects = (await (await request.get('/api/projects')).json()) as { projects: Array<{ id: string; name: string }> };
  const projectId = projects.projects.find((project) => project.name === projectName)!.id;
  const sessionIds = async () => ((await (await request.get(`/api/sessions?projectId=${projectId}`)).json()) as {
    sessions: Array<{ id: string }>;
  }).sessions.map((session) => session.id);
  const focusedId = () => page.evaluate((projectId) => {
    const stored = JSON.parse(localStorage.getItem('code-ai:device:v1:workspace') || '{}') as {
      scopes?: Record<string, { focusedSessionId?: string }>;
    };
    return stored.scopes?.[`project:${projectId}`]?.focusedSessionId;
  }, projectId);
  await expect.poll(focusedId).toBeTruthy();
  const archivedId = (await focusedId())!;
  const archiveRequests: string[] = [];
  page.on('request', (sent) => { if (sent.method() === 'POST' && sent.url().endsWith('/archive')) archiveRequests.push(sent.url()); });

  const menu = page.locator('.more-menu');
  const archive = page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Archive session', exact: true });
  await ensureRepository(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await conversation.locator('textarea').fill('Wait for reload cancellation.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.workspace-tab.active')).toHaveClass(/working/);
  await menu.locator(':scope > button').click();
  await expect(archive).toBeDisabled();
  await menu.locator(':scope > button').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(toast(page, 'cancelled')).toHaveAttribute('data-tone', 'info');

  await menu.locator(':scope > button').click();
  await expect(archive).toBeEnabled();
  expect(archiveRequests).toEqual([]);
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(2);

  // While the archive is in flight, the reopened menu cannot send a second one.
  let releaseArchive!: () => void;
  const archiveHeld = new Promise<void>((resolve) => { releaseArchive = resolve; });
  await page.route('**/api/sessions/*/archive', async (route) => { await archiveHeld; await route.continue(); });
  await archive.click();
  await expect(menu).not.toHaveAttribute('open');
  await menu.locator(':scope > button').click();
  await expect(archive).toBeDisabled();
  await menu.locator(':scope > button').click();
  releaseArchive();
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(1);
  expect(dialogs).toEqual([]);
  expect(archiveRequests).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Undo archive' })).toBeVisible();
  expect(await sessionIds()).not.toContain(archivedId);
  expect(await sessionIds()).toHaveLength(1);

  await page.getByRole('button', { name: 'Undo archive' }).click();
  await expect.poll(sessionIds).toContain(archivedId);
});

test('stacks notices as toasts in the canvas corner and lets only what can wait time out', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });
  await page.clock.install();
  await page.goto('/?project=none');
  await createNamedProject(page, `Toasts ${Date.now()}`);
  await startSession(page);
  await showCanvas(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const away = () => page.mouse.move(5, 700);
  // A toast that has begun to leave still shows while its row closes, so a toast is checked as
  // staying only once any leave would have finished.
  const settle = () => page.waitForTimeout(500);

  // A refused send is a warning in the canvas's top-right corner: under the canvas toolbar, left of
  // the conversation. Sending again counts it instead of stacking a second one.
  await conversation.locator('textarea').fill('Try without a repository');
  await conversation.getByRole('button', { name: 'Send' }).click();
  const refused = toast(page, 'Attach a repository and make it primary');
  await expect(refused).toHaveAttribute('data-tone', 'warning');
  await expect(refused).toHaveAttribute('role', 'status');
  // It slides in, so it is measured where it comes to rest.
  await refused.evaluate((element) => Promise.all(element.closest('.toast-slot')!.getAnimations().map((running) => running.finished)));
  const stage = (await page.locator('.canvas-stage').boundingBox())!;
  const dock = (await conversation.boundingBox())!;
  const placed = (await refused.boundingBox())!;
  expect(placed.y).toBeGreaterThanOrEqual(stage.y);
  expect(placed.x).toBeGreaterThanOrEqual(stage.x);
  expect(placed.x + placed.width).toBeLessThanOrEqual(dock.x - 12);
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(refused.locator('.toast-count [aria-hidden="true"]')).toHaveText('×2');
  await expect(page.locator('.toast')).toHaveCount(1);

  // A warning waits while the pointer rests on it, then leaves 10 s after its last raise.
  await refused.hover();
  await page.clock.fastForward(12_000);
  await settle();
  await expect(refused).toBeVisible();
  await away();
  await page.clock.fastForward(11_000);
  await expect(refused).toHaveCount(0);

  // A rejected busy send retains the blocker’s explicit cancellation action and its rejection message.
  await ensureRepository(page);
  await page.route('**/api/agent/message', (route) => route.fulfill({ status: 409, json: {
    error: 'Another turn is using this provider session.', activeRun: { runId: 'run-busy', sessionId: 'session-busy' },
  } }), { times: 1 });
  await page.route('**/api/agent/cancel', (route) => route.fulfill({ json: { ok: true } }));
  await conversation.getByRole('button', { name: 'Send' }).click();
  const busy = toast(page, 'Another turn is using this provider session.');
  await expect(busy).toHaveAttribute('data-tone', 'error');
  const cancel = page.waitForRequest((sent) => sent.url().endsWith('/api/agent/cancel'));
  await busy.getByRole('button', { name: 'Cancel session session-' }).click();
  expect((await cancel).postDataJSON()).toEqual({ runId: 'run-busy' });
  await expect(toast(page, 'Cancellation requested for session session-.')).toHaveAttribute('data-tone', 'success');
  await expect(busy).toHaveCount(0);

  // An error is announced as an alert and stays until dismissed.
  await page.route('**/api/sessions/*/sketches', (route) => route.fulfill({ status: 500, json: { error: 'Simulated sketch failure.' } }));
  await page.getByRole('button', { name: /Start a sketch/ }).click();
  const failure = page.getByRole('alert').filter({ hasText: 'Simulated sketch failure.' });
  await expect(failure).toHaveAttribute('data-tone', 'error');
  // On a phone the stack rises above the panel overlays, and the header's menus above the stack.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.new-session-menu > button').click();
  await page.getByRole('button', { name: 'Write first message' }).click({ trial: true });
  await page.locator('.new-session-menu > button').click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.fastForward(60_000);
  await settle();
  await expect(failure).toBeVisible();
  await failure.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(failure).toHaveCount(0);

  // Undo archive turns into the restored toast, which leaves 6 s later once the pointer is away.
  const menu = page.locator('.more-menu');
  await menu.locator(':scope > button').click();
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Archive session', exact: true }).click();
  const archived = toast(page, /^Archived “/);
  await expect(archived).toHaveAttribute('data-tone', 'success');
  expect(dialogs).toEqual([]);
  await archived.getByRole('button', { name: 'Undo archive' }).click();
  const restored = toast(page, /^Restored “/);
  await expect(restored).toBeVisible();
  await expect(archived).toHaveCount(0);
  await away();
  await page.clock.fastForward(5_000);
  await settle();
  await expect(restored).toBeVisible();
  await page.clock.fastForward(2_000);
  await expect(restored).toHaveCount(0);
});

test.describe('touch notifications', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('swipes individual notifications away without activating their actions', async ({ page, request }) => {
    const { checkouts } = await (await request.get('/api/checkouts')).json();
    const { project } = await (await request.post('/api/projects', { data: {
      name: `Touch notifications ${Date.now()}`,
      checkoutIds: [checkouts.find((checkout: { name: string }) => checkout.name === 'alpha').id],
    } })).json();
    const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json();
    await page.goto(`/?session=${session.id}`);
    await ensureConversationOpen(page);
    const conversation = page.getByRole('complementary', { name: 'Conversation' });
    await page.route('**/api/agent/message', (route) => route.fulfill({ status: 409, json: {
      error: 'Another turn is using this provider session.', activeRun: { runId: 'run-busy', sessionId: 'session-busy' },
    } }), { times: 1 });
    let cancellations = 0;
    await page.route('**/api/agent/cancel', (route) => {
      cancellations++;
      return route.fulfill({ json: { ok: true } });
    });
    await conversation.locator('textarea').fill('Show a busy-run notification');
    await conversation.getByRole('button', { name: 'Send' }).tap();
    const busy = toast(page, 'Another turn is using this provider session.');
    const cancel = busy.getByRole('button', { name: 'Cancel session session-' });
    await expect(cancel).toBeVisible();

    await page.route('**/api/sessions/*/sketches', (route) => route.fulfill({ status: 500, json: { error: 'Simulated sketch failure.' } }));
    const failure = toast(page, 'Simulated sketch failure.');
    async function raiseSketchFailure() {
      await ensureConversationOpen(page);
      await conversation.getByRole('button', { name: 'Attach', exact: true }).tap();
      await page.getByRole('menuitem', { name: 'New sketch', exact: true }).tap();
      await expect(failure).toBeVisible();
    }
    await raiseSketchFailure();
    await failure.getByRole('button', { name: 'Dismiss notification' }).tap();
    await expect(failure).toHaveCount(0);
    await raiseSketchFailure();
    await failure.evaluate((element) => Promise.all(element.closest('.toast-slot')!.getAnimations().map((animation) => animation.finished)));

    const cdp = await page.context().newCDPSession(page);
    async function dragFrom(target: Locator, dx: number, dy = 0) {
      const box = (await target.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const fraction of [0.25, 0.5, 0.75, 1]) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + fraction * dx, y: y + fraction * dy }] });
      }
    }
    const release = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await dragFrom(failure, 0, 80);
    await release();
    await dragFrom(cancel, 24);
    await release();
    await expect(busy).toHaveCSS('translate', 'none');

    await dragFrom(failure, -100);
    await expect(failure).toHaveCSS('translate', '-100px');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(failure).toHaveCSS('translate', 'none');

    await dragFrom(cancel, 100);
    await expect(busy).toHaveCSS('translate', '100px');
    await release();
    await expect(busy).toHaveCount(0);
    await expect(failure).toBeVisible();
    expect(cancellations).toBe(0);

    await dragFrom(failure, -100);
    await release();
    await expect(failure).toHaveCount(0);
    await cdp.detach();
  });
});

/** Open a project of its own bound to the alpha fixture. */
async function openAlphaProject(page: Page, request: APIRequestContext, name: string) {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as { checkouts: Array<{ id: string; name: string }> };
  const alpha = checkouts.find((checkout) => checkout.name === 'alpha')!;
  const { project } = await (await request.post('/api/projects', { data: { name: `${name} ${Date.now()}`, checkoutIds: [alpha.id] } })).json();
  await page.goto(`/?project=${project.id}`);
  await startSession(page);
}

test('keeps Refresh approval status until the approval status is confirmed', async ({ page, request }) => {
  await openAlphaProject(page, request, 'Approval refresh');
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await chooseMode(conversation, 'Agent');
  await conversation.locator('textarea').fill('Make one approved edit.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  const approval = conversation.getByRole('region', { name: 'Pending approvals', exact: true });
  await expect(approval).toBeVisible();

  // The decision never arrives, and at first its status cannot be read either.
  const statusRead = /\/api\/agent\/runs\?sessionId=/;
  await page.route('**/api/agent/permission', (route) => route.abort());
  await page.route(statusRead, (route) => route.abort());
  await approval.getByRole('button', { name: 'Allow once', exact: true }).click();
  const unknown = toast(page, 'Delivery could not be confirmed');
  await expect(unknown).toHaveAttribute('data-tone', 'error');
  const refresh = unknown.getByRole('button', { name: 'Refresh approval status' });
  const failedRead = page.waitForEvent('requestfailed', (failed) => statusRead.test(failed.url()));
  await refresh.click();
  await failedRead;
  await page.waitForTimeout(500);
  await expect(refresh).toBeVisible();
  // Dismissed while the status is still unknown, it comes back with its Refresh.
  await unknown.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(page.locator('.toast-slot.leaving')).toHaveCount(0);
  await expect(refresh).toBeVisible();

  // Once the status reads, the request is still waiting: the toast goes and the card decides again.
  await page.unroute(statusRead);
  await page.unroute('**/api/agent/permission');
  await refresh.click();
  await expect(unknown).toHaveCount(0);
  await approval.getByRole('button', { name: 'Deny' }).click();
  await expect(approval).toHaveCount(0);
  await expect(conversation.locator('.chat-message.assistant.complete')).toContainText('Edit denied');
});

test('keeps a toast on screen beside the Spatial room, at every width', async ({ page, request }) => {
  await openAlphaProject(page, request, 'Spatial toasts');
  await showCanvas(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await conversation.locator('textarea').fill('Draw a simple architecture');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/);
  await page.getByRole('button', { name: 'Spatial', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Spatial canvas projection' })).toBeVisible();
  await page.route('**/api/sessions/*/sketches', (route) => route.fulfill({ status: 503, json: { error: 'Simulated sketch failure.' } }));
  await ensureConversationOpen(page);
  await page.getByRole('button', { name: 'Attach', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New sketch', exact: true }).click();
  const failure = toast(page, 'Simulated sketch failure.');
  await expect(failure).toBeVisible();

  for (const width of [1440, 800, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await failure.evaluate((element) => Promise.all(element.closest('.toast-slot')!.getAnimations().map((running) => running.finished)));
    const placed = (await failure.boundingBox())!;
    expect(placed.x, `left edge at ${width}px`).toBeGreaterThanOrEqual(width < 740 ? 0 : 48);
    expect(placed.x + placed.width, `right edge at ${width}px`).toBeLessThanOrEqual(width);
  }
});

test('separates replay from live recovery events and keeps terminal actions per session', async ({ page }) => {
  await page.goto('/?project=none');
  await createNamedProject(page, `Recovery outcomes ${Date.now()}`);

  await startSession(page);
  await attachRepository(page, 'beta');
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill('Concurrent slot recovery one');
  await page.getByRole('button', { name: 'Send' }).click();

  await startSession(page);
  await attachRepository(page, 'alpha');
  await page.getByRole('button', { name: 'Make alpha primary' }).click();
  await chooseMode(page, 'Plan');
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill('Concurrent slot recovery two');
  await page.getByRole('button', { name: 'Send' }).click();

  const firstTab = page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab', { name: /Concurrent slot recovery one/ });
  const secondTab = page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab', { name: /Concurrent slot recovery two/ });
  await expect(firstTab).toHaveClass(/working/);
  await expect(secondTab).toHaveClass(/working/);
  await firstTab.click();

  await page.route(/\/api\/agent\/stream\?runId=/, async (route) => {
    const runId = new URL(route.request().url()).searchParams.get('runId')!;
    const frames = [
      {
        type: 'permission-request', runId, requestId: `replayed-${runId}`, participantId: 'recovered-agent',
        tool: 'Edit', detail: 'replayed approval',
      },
      {
        type: 'error', runId, code: 'max-turns', message: `Synthetic limit ${runId.slice(0, 8)}`,
        retryable: true, delivery: 'possibly-sent',
      },
      { type: 'done', runId, durationMs: 1, cancelled: false },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      headers: { 'X-CodeAI-Replay-Events': '2' },
      body: `${frames.map((frame) => JSON.stringify(frame)).join('\n')}\n`,
    });
  });

  await page.reload();
  await expect(toast(page, 'Synthetic limit')).toHaveAttribute('data-tone', 'warning');
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
  const firstFailure = await toast(page, 'Synthetic limit').locator('p').textContent();

  // The replayed permission does not count, while a terminal error buffered in the attachment gap
  // restores one attention marker without duplicating an unread already persisted on this device.
  await expect(secondTab.locator('.unread-badge')).toHaveText('1');
  await secondTab.click();
  await expect(toast(page, 'Synthetic limit')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
  const secondFailure = await toast(page, 'Synthetic limit').locator('p').textContent();
  expect(secondFailure).not.toBe(firstFailure);

  const continuation = page.waitForRequest((request) => (
    request.url().endsWith('/api/agent/message')
      && (request.postDataJSON() as { text?: string }).text === 'Continue where you stopped.'
  ));
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  expect((await continuation).postDataJSON()).toMatchObject({ mode: 'plan' });

  await firstTab.click();
  await expect(toast(page, firstFailure!)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
});

test('preserves device views when the session catalog request fails', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  const draft = `preserve this draft ${Date.now()}`;
  await page.getByRole('complementary', { name: 'Conversation' }).locator('textarea').fill(draft);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('code-ai:device:v1:workspace'))).toContain(draft);
  const before = await page.evaluate(() => localStorage.getItem('code-ai:device:v1:workspace'));

  const catalogRequest = /\/api\/sessions\?(?:projectId=|loose=true)/;
  await page.route(catalogRequest, async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Temporary catalog failure.' }),
    });
  });
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'Temporary catalog failure' })).toHaveClass(/\btoast\b/);
  await expect(page.getByRole('button', { name: 'Continue in new session' })).toHaveCount(0);
  const after = await page.evaluate(() => localStorage.getItem('code-ai:device:v1:workspace'));
  expect(JSON.parse(after!)).toEqual(JSON.parse(before!));

  await page.unroute(catalogRequest);
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Conversation' }).locator('textarea')).toHaveValue(draft);
});

test('explains sessions hidden because a newer CodeAI wrote them, only while there are some', async ({ page, request }) => {
  const projectName = `Newer format ${Date.now()}`;
  const { project } = await (await request.post('/api/projects', { data: { name: projectName, checkoutIds: [] } })).json();
  const created = await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } });
  expect(created.status()).toBe(201);
  const { session } = await created.json();
  const { project: other } = await (await request.post('/api/projects', { data: { name: `${projectName} (other)`, checkoutIds: [] } })).json();
  let newerFormatSessions = 2;
  await page.route('**/api/health', async (route) => {
    const upstream = await route.fetch();
    await route.fulfill({ response: upstream, json: { ...await upstream.json(), newerFormatSessions } });
  });
  const notice = page.getByRole('status').filter({ hasText: 'newer CodeAI' });
  await page.goto(`/?project=${other.id}`);
  await expect(notice).toHaveText(/^2 sessions were written by a newer CodeAI and are hidden here\./);
  await expect(page.locator('.project-search-trigger')).toContainText(other.name);
  // Opening another project's session from the Arena reloads this machine's catalog, not its health.
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  const arena = page.getByRole('main', { name: 'Arena' });
  await arena.getByRole('tab', { name: /Active/ }).click();
  await arena.locator(`a[href="/?session=${session.id}"]`).click();
  await expect(page.locator('.project-search-trigger')).toContainText(projectName);
  await expect(notice).toHaveText(/^2 sessions were written by a newer CodeAI and are hidden here\./);
  await notice.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(notice).toHaveCount(0);

  newerFormatSessions = 1;
  await page.reload();
  await expect(notice).toHaveText(/^1 session was written by a newer CodeAI and is hidden here\./);

  newerFormatSessions = 0;
  const loaded = page.waitForResponse('**/api/health');
  await page.reload();
  await loaded;
  await expect(page.locator('.project-search-trigger')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('sketches a blank canvas and sends the drawing as the instruction', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  await ensureRepository(page);
  await closeConversation(page);

  // A sketch is reachable before any diagram exists — that is the point of it.
  await page.getByRole('button', { name: /Start a sketch/ }).click();
  await expect(page.locator('.sketch-sheet')).toBeVisible();
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Sketch 1');

  await page.getByRole('button', { name: 'Pen (P)' }).click();
  const ink = page.locator('svg.ink-layer');
  const box = await ink.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width * .3, box!.y + box!.height * .3);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * .6, box!.y + box!.height * .5, { steps: 8 });
  await page.mouse.up();
  await openConversation(page);
  await expect(page.locator('.attachment-chip')).toContainText('Your sketch included · 1 mark');
  // The drawing is the instruction: sending needs no typed text.
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.chat-message.user')).toContainText('1 sketch attached');
  await expect(page.locator('.chat-message.assistant.complete')).toBeVisible();

  await closeConversation(page);
  await page.reload();
  await expect(page.locator('.sketch-sheet')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Drawing layer with 1 marks', exact: true })).toBeVisible();
  await activityView(page, 'History').click();
  await expect(page.locator('.navigator-item')).toContainText('Sketch 1');
});

test('selects and resizes sketch text while letting drawing tools start over it', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  await ensureRepository(page);
  await closeConversation(page);
  await page.getByRole('button', { name: 'Start a sketch' }).click();
  const ink = page.locator('svg.ink-layer');
  await expect(ink).toBeVisible();
  const sheet = (await ink.boundingBox())!;
  await page.getByRole('button', { name: 'Text (T)' }).click();
  page.once('dialog', (dialog) => dialog.accept('Sketch label'));
  await page.mouse.click(sheet.x + sheet.width * .35, sheet.y + sheet.height * .45);

  const label = ink.locator('text[data-mark-id]');
  const handle = ink.getByRole('button', { name: 'Resize text', exact: true });
  const scene = page.locator('.diagram-scene');
  await expect(label).toHaveAttribute('font-size', '18');
  await page.getByRole('button', { name: 'Pointer (V)' }).click();
  const camera = await scene.getAttribute('style');
  const text = (await label.boundingBox())!;
  await page.mouse.move(text.x + text.width / 2, text.y + text.height / 2);
  await page.mouse.down();
  await page.mouse.move(text.x + text.width + 30, text.y + text.height + 20, { steps: 4 });
  await page.mouse.up();
  await expect(scene).toHaveAttribute('style', camera!);
  await expect(handle).toBeVisible();

  const corner = (await handle.boundingBox())!;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + 80, corner.y + corner.height / 2 - 10, { steps: 6 });
  await page.mouse.up();
  const resized = (await label.getAttribute('font-size'))!;
  expect(Number(resized)).toBeGreaterThan(18);
  await expect(scene).toHaveAttribute('style', camera!);
  await page.getByRole('button', { name: 'Undo drawing' }).click();
  await expect(label).toHaveAttribute('font-size', '18');
  await page.getByRole('button', { name: 'Redo drawing' }).click();
  await expect(label).toHaveAttribute('font-size', resized);

  const grownCorner = (await handle.boundingBox())!;
  await page.mouse.move(grownCorner.x + grownCorner.width / 2, grownCorner.y + grownCorner.height / 2);
  await page.mouse.down();
  await page.mouse.move(grownCorner.x + grownCorner.width / 2 + 40, grownCorner.y + grownCorner.height / 2 - 5);
  await expect(label).not.toHaveAttribute('font-size', resized);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(label).toHaveAttribute('font-size', resized);
  await expect(handle).toHaveCount(0);
  await label.press('Enter');
  await expect(handle).toBeVisible();

  await page.getByRole('button', { name: 'Pen (P)' }).click();
  await expect(handle).toHaveCount(0);
  const resizedBox = (await label.boundingBox())!;
  await page.mouse.move(resizedBox.x + resizedBox.width / 2, resizedBox.y + resizedBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizedBox.x + resizedBox.width + 30, resizedBox.y + resizedBox.height + 35, { steps: 4 });
  await page.mouse.up();
  await expect(ink.locator('polyline[data-mark-id]')).toHaveAttribute('points', /\S+ \S+/);
  await expect(scene).toHaveAttribute('style', camera!);

  await openConversation(page);
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/agent/message'));
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const { diagramAttachments } = (await sent).postDataJSON();
  expect(diagramAttachments[0].marks).toEqual([
    expect.objectContaining({ kind: 'text', text: 'Sketch label', fontSize: Number(resized) }),
    expect.objectContaining({ kind: 'pen' }),
  ]);
  expect(diagramAttachments[0].compositePngDataUrl).toMatch(/^data:image\/png;base64,/);
  await expect(page.locator('.chat-message.user')).toContainText('1 sketch attached');
  await page.reload();
  await expect(label).toHaveAttribute('font-size', resized);
  await expect(ink.locator('polyline[data-mark-id]')).toHaveCount(1);
});

test('discovers, reattaches, and cancels a turn that outlives a reload', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  await ensureRepository(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await conversation.locator('textarea').fill('Wait for reload cancellation.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.turn-activity')).toContainText('Read · README.md');

  const discovery = page.waitForResponse((response) => response.url().endsWith('/api/agent/runs'));
  await page.reload();
  expect((await (await discovery).json()).active).toHaveLength(1);
  // The session's tab carries a reattached turn while the conversation is closed.
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab', { selected: true })).toHaveClass(/working/);
  await ensureConversationOpen(page);
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(toast(page, 'cancelled')).toHaveAttribute('data-tone', 'info');
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
});

test('recovers a host-wide run in its canonical project scope', async ({ page }) => {
  const ownerProject = `ZZZ run owner ${Date.now()}`;
  const landingProject = `AAA reload landing ${Date.now()}`;
  await page.goto('/?project=none');
  await createNamedProject(page, ownerProject);
  await createNamedProject(page, landingProject);
  await page.locator('.project-search-trigger').click();
  await page.getByRole('option', { name: new RegExp(ownerProject) }).click();
  await startSession(page);
  await ensureRepository(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await conversation.locator('textarea').fill('Wait for reload cancellation.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.turn-activity')).toContainText('Read · README.md');

  await page.reload();
  await expect(page.locator('.project-search-trigger')).toContainText(ownerProject);
  // The session's tab carries a reattached turn while the conversation is closed.
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab', { selected: true })).toHaveClass(/working/);
  await ensureConversationOpen(page);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(toast(page, 'cancelled')).toHaveAttribute('data-tone', 'info');
});

test('traces an Agent run without implying progress and shifts to wait for approval', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  await ensureRepository(page);
  await showCanvas(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await chooseMode(conversation, 'Agent');

  await conversation.locator('textarea').fill('Make one approved edit.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.run-ribbon')).toHaveClass(/awaiting-approval/);
  await expect(page.locator('.run-ribbon')).not.toHaveAttribute('role', 'progressbar');
  await expect(conversation.getByRole('region', { name: 'Pending approvals', exact: true })).toBeVisible();
  await expect(page.locator('.run-ribbon-line')).toHaveCSS('animation-name', 'ribbon-breathe');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.run-ribbon-line')).toHaveCSS('animation-name', 'none');

  await conversation.getByRole('button', { name: 'Deny' }).click();
  await expect(conversation.getByRole('region', { name: 'Pending approvals', exact: true })).toHaveCount(0);
  await expect(conversation.locator('.chat-message.assistant.complete')).toContainText('Edit denied');
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/);
});

test('adds a role participant and performs an explicit quick handoff', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  await ensureRepository(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const composer = conversation.locator('textarea');

  await composer.fill('Summarize the current architecture in one paragraph.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.locator('.chat-message.assistant.complete')).toBeVisible();

  await sessionAgents(page).click();
  const addAgentPanel = page.locator('.desktop-picker-paper:visible');
  await expect(addAgentPanel).toBeVisible();
  const [drawerBox, addAgentPanelBox] = await Promise.all([
    conversation.boundingBox(),
    addAgentPanel.boundingBox(),
  ]);
  expect(drawerBox).not.toBeNull();
  expect(addAgentPanelBox).not.toBeNull();
  expect(addAgentPanelBox!.x).toBeGreaterThanOrEqual(drawerBox!.x);
  expect(addAgentPanelBox!.x + addAgentPanelBox!.width).toBeLessThanOrEqual(
    drawerBox!.x + drawerBox!.width,
  );
  await addAgentPanel.getByRole('button', { name: 'Add participant', exact: true }).click();
  await page.locator('.desktop-picker-paper:visible').getByLabel('Role').selectOption('reviewer');
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Add agent', exact: true }).click();
  await expect(addAgentPanel).toBeHidden();
  await sessionAgents(page).click();
  await expect(page.locator('.desktop-picker-paper:visible .participant-row button')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(sessionAgents(page)).toContainText('Claude Reviewer');

  // Select the main coder, then use the reviewer handoff chip. It prefills but does not send.
  await selectAgent(page, 'Main');
  await reviewerHandoff(page);
  await expect(composer).toHaveValue(/Review the latest proposal or changes above/);
  await expect(sessionAgents(page)).toContainText('Claude Reviewer');
  await expect(conversation.locator('.chat-message.user')).toHaveCount(1);

  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.locator('.chat-message.user')).toHaveCount(2);
  await expect(conversation.locator('.chat-message.user').last()).toContainText('→ @Claude Reviewer');
  await expect(conversation.locator('.chat-message.assistant.complete').last()).toContainText('Claude Reviewer');

  // A completed retained reviewer run must not announce itself as live or rewrite the persisted
  // device-local selection when this browser reloads.
  await selectAgent(page, 'Main');
  const discovery = page.waitForResponse((response) => response.url().endsWith('/api/agent/runs'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  expect((await (await discovery).json()).active).toHaveLength(0);
  await expect(page.locator('.unread-badge, .layout-badge')).toHaveCount(0);
  await ensureConversationOpen(page);
  await expectSelectedMain(page);
  await expect(page.locator('.stream-preview')).toHaveCount(0);
  await expect(page.locator('.toast')).toHaveCount(0);

  await selectAgent(page, 'Reviewer');
  await sessionAgents(page).click();
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Make @Claude Reviewer the main agent' }).click();
  await expectSelectedMain(page);
});

test('sends each agent\'s own model and effort, keeps them across a reload, and fits a phone', async ({ page }) => {
  await page.goto('/?project=none');
  await startSession(page);
  await ensureRepository(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const composer = conversation.locator('textarea');
  const menu = conversation.locator('.model-menu');
  const summary = menu.getByRole('button', { name: /Model and effort/ });
  const models = page.getByRole('radiogroup', { name: 'Model' });
  const efforts = page.getByRole('radiogroup', { name: 'Effort' });
  const answers = conversation.locator('.chat-message.assistant.complete');
  let turns = 0;
  const send = async (text?: string) => {
    const requested = page.waitForRequest((request) => request.url().endsWith('/api/agent/message'));
    if (text) await composer.fill(text);
    await conversation.getByRole('button', { name: 'Send' }).click();
    const body = (await requested).postDataJSON() as { participantId: string; model?: string; effort?: string };
    await expect(answers).toHaveCount(++turns);
    return body;
  };
  const choose = async (model: string, effort?: string) => {
    await summary.click();
    await models.getByRole('radio', { name: model, exact: true }).click();
    if (effort) await efforts.getByRole('radio', { name: effort, exact: true }).click();
    await page.keyboard.press('Escape');
  };

  // Default sends neither field, exactly as before.
  await expect(summary).toHaveText('Default');
  const plain = await send('Summarize the current architecture in one paragraph.');
  expect(plain).not.toHaveProperty('model');
  expect(plain).not.toHaveProperty('effort');

  // A model without efforts drops the effort group and resets the effort to Default.
  await choose('Opus', 'High');
  await expect(summary).toHaveText('Opus · High');
  await choose('Haiku');
  await expect(summary).toHaveText('Haiku');
  await summary.click();
  await expect(efforts).toHaveCount(0);
  await page.keyboard.press('Escape');

  await choose('Sonnet', 'Low');
  await expect(summary).toHaveText('Sonnet · Low');
  const chosen = await send('Explain the entry point briefly.');
  expect(chosen).toMatchObject({ participantId: plain.participantId, model: 'sonnet', effort: 'low' });

  // A second agent starts at this device's last choice for its provider and keeps its own choice.
  await sessionAgents(page).click();
  await page.getByRole('button', { name: 'Add participant', exact: true }).click();
  await page.locator('.desktop-picker-paper:visible').getByLabel('Role').selectOption('reviewer');
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Add agent', exact: true }).click();
  await expect(sessionAgents(page)).toContainText('Claude Reviewer');
  await expect(summary).toHaveText('Sonnet · Low');
  await choose('Opus', 'Extra high');
  await expect(summary).toHaveText('Opus · Extra high');

  await selectAgent(page, 'Main');
  await expect(summary).toHaveText('Sonnet · Low');
  // A handoff addresses the reviewer, so the turn carries the reviewer's choice.
  await reviewerHandoff(page);
  await expect(summary).toHaveText('Opus · Extra high');
  const handoff = await send();
  expect(handoff.participantId).not.toBe(plain.participantId);
  expect(handoff).toMatchObject({ model: 'opus', effort: 'xhigh' });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await ensureConversationOpen(page);
  const reloaded = page.getByRole('complementary', { name: 'Conversation' });
  await expect(reloaded.locator('.model-menu > button')).toHaveText('Opus · Extra high');
  await selectAgent(page, 'Main');
  await expect(reloaded.locator('.model-menu > button')).toHaveText('Sonnet · Low');

  // At phone width nothing in the composer row overlaps, and the open menu stays on screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-0/);
  await ensureConversationOpen(page);
  const row = page.getByRole('complementary', { name: 'Conversation' }).locator('.composer-actions');
  await expect(row).toBeVisible();
  const boxes = (await Promise.all((await row.locator(':scope > *').all()).map((item) => item.boundingBox())))
    .filter((box): box is NonNullable<typeof box> => Boolean(box && box.width > 0));
  // Attach, the mode picker, the model menu, session settings, and Send.
  expect(boxes).toHaveLength(5);
  const rowBox = (await row.boundingBox())!;
  for (const [index, box] of boxes.entries()) {
    expect(box.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
    for (const other of boxes.slice(index + 1)) {
      const overlaps = box.x < other.x + other.width && other.x < box.x + box.width
        && box.y < other.y + other.height && other.y < box.y + box.height;
      expect(overlaps, `${JSON.stringify(box)} overlaps ${JSON.stringify(other)}`).toBe(false);
    }
  }
  const expectOnScreen = async (menu: Locator) => {
    await menu.locator(':scope > button').click();
    const panel = (await page.locator('.desktop-picker-paper:visible').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(390);
    expect(panel.y).toBeGreaterThanOrEqual(0);
  };
  for (const menu of [row.locator('.attach-menu'), row.locator('.mode-menu')]) {
    await expectOnScreen(menu);
    await page.keyboard.press('Escape');
  }
  await showSessionSettings(conversation);
  await expectOnScreen(conversation.locator('.execution-menu'));
  await page.keyboard.press('Escape');
  await conversation.getByRole('button', { name: 'Session settings', exact: true }).click();
  await expectOnScreen(row.locator('.model-menu'));

  // Escape and a press outside close the menu, and so does a turn starting while it is open.
  const phoneMenu = row.locator('.model-menu');
  const phoneComposer = page.getByRole('complementary', { name: 'Conversation' }).locator('textarea');
  await page.keyboard.press('Escape');
  await expect(phoneMenu.getByRole('button')).toHaveAttribute('aria-expanded', 'false');
  await row.locator('.model-menu > button').click();
  const fieldBox = (await phoneComposer.boundingBox())!;
  await page.mouse.click(fieldBox.x + 10, fieldBox.y + 10);
  await expect(phoneMenu.getByRole('button')).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape');
  await phoneComposer.fill('One more turn.');
  await phoneComposer.press('Enter');
  await expect(phoneMenu.getByRole('button')).toHaveAttribute('aria-expanded', 'false');
});

test('starts new sessions and agents at this device\'s last mode, model, and effort', async ({ page, request }) => {
  // A project of its own with a repository, so the only open views are the ones this test starts and
  // a turn can run.
  const projectName = `Remembered choices ${Date.now()}`;
  const { checkouts } = await (await request.get('/api/checkouts')).json() as { checkouts: { id: string }[] };
  const { project } = await (await request.post('/api/projects', { data: { name: projectName, checkoutIds: [checkouts[0].id] } }))
    .json() as { project: { id: string } };
  await page.goto(`/?project=${project.id}`);
  await expect(page.locator('.project-search-trigger')).toContainText(projectName);
  await startSession(page);
  await showCanvas(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const menu = conversation.locator('.model-menu');
  const summary = menu.getByRole('button', { name: /Model and effort/ });
  const choose = async (model: string, effort?: string) => {
    await summary.click();
    await page.getByRole('radiogroup', { name: 'Model' }).getByRole('radio', { name: model, exact: true }).click();
    if (effort) await page.getByRole('radiogroup', { name: 'Effort' }).getByRole('radio', { name: effort, exact: true }).click();
    await page.keyboard.press('Escape');
  };
  const tabs = page.locator('.workspace-tab');
  const openTab = async (index: number) => {
    await tabs.nth(index).click();
    await ensureConversationOpen(page);
  };

  // Before any choice on this device a new session starts in Ask at Default, and keeps both as its own.
  await expect(modePicker(conversation)).toHaveText('Ask');
  await expect(summary).toHaveText('Default');
  await startSession(page);
  await chooseMode(conversation, 'Plan');
  await choose('Opus', 'High');
  await expect(summary).toHaveText('Opus · High');
  await openTab(0);
  await expect(modePicker(conversation)).toHaveText('Ask');
  await expect(summary).toHaveText('Default');
  await openTab(1);

  // A new session opens in the last mode, at the provider's last model and effort, and sends them.
  await startSession(page);
  await expect(modePicker(conversation)).toHaveText('Plan');
  await expect(summary).toHaveText('Opus · High');
  const requested = page.waitForRequest((request) => request.url().endsWith('/api/agent/message'));
  await conversation.locator('textarea').fill('Plan a small refactor.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  expect((await requested).postDataJSON()).toMatchObject({ mode: 'plan', model: 'opus', effort: 'high' });
  await expect(conversation.locator('.chat-message.assistant.complete')).toHaveCount(1);

  // A new agent starts there too. Every agent keeps the choice it started with, or its own, when
  // another agent's choice moves the device's last one.
  const addAgent = async (role: string) => {
    await sessionAgents(page).click();
    await page.getByRole('button', { name: 'Add participant', exact: true }).click();
    await page.locator('.desktop-picker-paper:visible').getByLabel('Role').selectOption(role);
    await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Add agent', exact: true }).click();
    await expect(sessionAgents(page)).toContainText(`Claude ${role[0].toUpperCase()}${role.slice(1)}`);
  };
  await addAgent('reviewer');
  await expect(summary).toHaveText('Opus · High');
  await choose('Default', 'Default');
  await expect(summary).toHaveText('Default');
  await selectAgent(page, 'Main');
  await expect(summary).toHaveText('Opus · High');
  await addAgent('tester');
  await expect(summary).toHaveText('Default');
  await selectAgent(page, 'Main');
  await choose('Sonnet', 'Low');
  await selectAgent(page, 'Tester');
  await expect(summary).toHaveText('Default');
  await selectAgent(page, 'Reviewer');
  await expect(summary).toHaveText('Default');

  // A session keeps its own mode when another session changes the device's last mode.
  await chooseMode(conversation, 'Agent');
  await openTab(1);
  await expect(modePicker(conversation)).toHaveText('Plan');

  // After a reload every choice is where it was, and the next session starts at the last ones.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ensureConversationOpen(page);
  await expect(modePicker(conversation)).toHaveText('Plan');
  await expect(summary).toHaveText('Opus · High');
  await openTab(2);
  await expect(modePicker(conversation)).toHaveText('Agent');
  await selectAgent(page, 'Main');
  await expect(summary).toHaveText('Sonnet · Low');
  await selectAgent(page, 'Reviewer');
  await expect(summary).toHaveText('Default');
  await startSession(page);
  await expect(modePicker(conversation)).toHaveText('Agent');
  await expect(summary).toHaveText('Sonnet · Low');

  // The new session keeps the mode it started with when another session moves the last mode.
  await openTab(2);
  await chooseMode(conversation, 'Plan');
  await openTab(3);
  await expect(modePicker(conversation)).toHaveText('Agent');

  // A session started elsewhere, on another device for example, has no choices of its own on this
  // device and shows the last ones.
  const { session: elsewhere } = await (await request.post('/api/sessions', { data: { provider: 'claude', projectId: project.id } }))
    .json() as { session: { id: string } };
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.project-search-trigger')).toContainText(projectName);
  await sessionTab(page, elsewhere.id).click();
  await ensureConversationOpen(page);
  await expect(modePicker(conversation)).toHaveText('Plan');
  await expect(summary).toHaveText('Sonnet · Low');

  // The Arena's form opens at the last mode, and what it creates with becomes the last choice.
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  const arena = page.getByRole('main', { name: 'Arena' });
  await page.locator('.app-header').getByRole('button', { name: 'New session', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New session', exact: true });
  await expect(create.getByLabel('Mode', { exact: true })).toHaveValue('plan');
  await create.getByLabel('Mode', { exact: true }).selectOption('agent');
  await startWithMessage(page, 'Review this project.');
  await expect(page).toHaveURL(/\/\?(?:session|project)=/);
  await expect(modePicker(conversation)).toHaveText('Agent');
  await startSession(page);
  await expect(modePicker(conversation)).toHaveText('Agent');
});

test('offers Auto only where the provider advertises it and remembers it for new Local sessions', async ({ page, request }) => {
  const projectName = `Auto mode ${Date.now()}`;
  const { checkouts } = await (await request.get('/api/checkouts')).json() as { checkouts: { id: string }[] };
  const { project } = await (await request.post('/api/projects', { data: { name: projectName, checkoutIds: [checkouts[0].id] } })).json();
  await page.goto(`/?project=${project.id}`);
  await expect(page.locator('.project-search-trigger')).toContainText(projectName);
  await startSession(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const modes = page.getByRole('radiogroup', { name: 'Agent mode' }).getByRole('radio');

  // This server's Claude does not advertise Auto, so the picker does not list it, even disabled.
  await modePicker(conversation).click();
  await expect(modes).toHaveText([/^Ask/, /^Plan/, /^Agent/]);
  await modePicker(conversation).click();

  // A provider that advertises it: readiness is what the picker reads.
  await page.route('**/api/health', async (route) => {
    const response = await route.fetch();
    type Providers = { claude: { supportedModes: string[] } };
    const body = await response.json() as { providers: Providers; executions: { local: { providers: Providers } } };
    // Local only: Docker never advertises Auto.
    for (const providers of [body.providers, body.executions.local.providers]) providers.claude.supportedModes.push('auto');
    await route.fulfill({ response, json: body });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ensureConversationOpen(page);
  await modePicker(conversation).click();
  await expect(modes).toHaveText([/^Ask/, /^Plan/, /^Agent/, /^Auto/]);
  await expect(modes.nth(3)).toHaveAttribute('title', /anything outside the sandbox asks you\. Network, commits, and writes outside the checkout always ask\.$/);
  await modePicker(conversation).click();
  await chooseMode(conversation, 'Auto');
  await expect(modePicker(conversation)).toHaveAccessibleName('Mode: Auto. Edits in a sandbox · asks beyond it');
  await showSessionSettings(conversation);
  await expect(conversation.locator('.execution-line')).toContainText('Edits in a sandbox · asks beyond it');

  // The turn names Auto and nothing else about its policy. The real server still refuses it for a
  // provider that does not advertise it, whatever the browser believed.
  const requested = page.waitForRequest((sent) => sent.url().endsWith('/api/agent/message'));
  await conversation.locator('textarea').fill('Add a test file.');
  await conversation.getByRole('button', { name: 'Send' }).click();
  expect((await requested).postDataJSON()).toMatchObject({ mode: 'auto' });
  expect(Object.keys((await requested).postDataJSON()).sort()).toEqual(['diagramAttachments', 'messageId', 'mode', 'participantId', 'reportAttachments', 'sessionId', 'text']);
  await expect(toast(page, 'Claude is not healthy for auto mode in this CodeAI configuration.')).toBeVisible();

  // Auto stays with its session across a reload, and the next Local session inherits it.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ensureConversationOpen(page);
  await expect(modePicker(conversation)).toHaveText('Auto');
  await startSession(page);
  await expect(modePicker(conversation)).toHaveText('Auto');
  await page.locator('.workspace-tab').first().click();
  await ensureConversationOpen(page);
  await expect(modePicker(conversation)).toHaveText('Auto');

  // The Arena's form offers and restores Auto when this provider advertises it.
  await chooseMode(conversation, 'Auto');
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  const arena = page.getByRole('main', { name: 'Arena' });
  await page.locator('.app-header').getByRole('button', { name: 'New session', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New session', exact: true });
  await expect(create.getByLabel('Mode', { exact: true }).locator('option')).toHaveCount(4);
  await expect(create.getByLabel('Mode', { exact: true }).locator('option[value=auto]')).toHaveCount(1);
  await expect(create.getByLabel('Mode', { exact: true })).toHaveValue('auto');
});

test('attaches from the composer, picks a mode from the keyboard, and names the execution under it', async ({ page, request, baseURL }) => {
  const disabled = await request.patch('/api/execution/docker', { headers: { Origin: baseURL! }, data: { enabled: false } });
  expect(disabled.ok()).toBe(true);
  const projectName = `E2E composer ${Date.now()}`;
  const { checkouts } = await (await request.get('/api/checkouts')).json() as { checkouts: { id: string; name: string }[] };
  const { project } = await (await request.post('/api/projects', { data: { name: projectName, checkoutIds: [checkouts.find((checkout) => checkout.name === 'alpha')!.id] } })).json();
  await page.goto(`/?project=${project.id}`);
  await expect(page.locator('.project-search-trigger')).toContainText(projectName);
  await startSession(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const picker = modePicker(conversation);
  const hint = conversation.locator('.execution-hint');

  // The execution is named once, under the composer, followed by the mode's hint.
  await expect(conversation.locator(':scope > header')).not.toContainText(/Local|Docker|Continue in/);
  await showSessionSettings(conversation);
  await expect(conversation.getByLabel(/^Execution: /)).toHaveText('Local');
  await expect(picker).toHaveText('Ask');
  await expect(hint).toHaveText('Read-only · git history');
  await conversation.getByLabel(/^Execution: /).click();
  const continuation = page.getByRole('menu', { name: 'Execution' }).getByRole('menuitem', { name: 'Continue in Docker…', exact: true });
  await expect(continuation).toBeDisabled();
  await expect(continuation).toHaveAccessibleDescription('Enable Docker in More → Machine settings to continue there.');
  await page.keyboard.press('Escape');

  await conversation.locator('textarea').fill('Show two alternatives');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.locator('.diagram-card')).toHaveCount(2);
  await showCanvas(page);
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/);
  // Mermaid renders one at a time; once the cards have rendered, a thumbnail would have too.
  await expect(conversation.locator('.diagram-card-svg svg')).toHaveCount(2);

  // Closed, the attach menu renders no thumbnail; open, it renders the ones it shows.
  const attach = conversation.getByLabel('Attach', { exact: true });
  const attachMenu = page.getByRole('menu', { name: 'Attach to the next instruction' });
  const chips = conversation.locator('.attachment-chip');
  await expect(conversation.locator('.attach-menu .canvas-thumbnail [data-mermaid-theme]')).toHaveCount(0);
  await attach.click();
  const first = attachMenu.getByRole('menuitemcheckbox', { name: 'Diagram 1', exact: true });
  const second = attachMenu.getByRole('menuitemcheckbox', { name: 'Diagram 2', exact: true });
  await expect(attachMenu.getByRole('menuitemcheckbox')).toHaveCount(2);
  await expect(first).toHaveAttribute('aria-checked', 'true');
  await expect(first).toContainText('Included');
  await expect(first).toHaveAccessibleDescription('sequence · on the canvas');
  await expect(second).toHaveAttribute('aria-checked', 'false');
  await expect(second).toHaveAccessibleDescription(/^state · /);
  await expect(attachMenu.locator('.canvas-thumbnail [data-mermaid-theme] svg')).toHaveCount(2);
  await expect(attachMenu.getByRole('menuitem', { name: 'Headset report…' })).toHaveCount(0);

  // Choosing a canvas toggles the same chip History's Attach next does.
  await expect(chips).toHaveCount(1);
  await second.click();
  await expect(attachMenu).toBeHidden();
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(1)).toContainText('Additional diagram included');
  await attach.click();
  await expect(second).toHaveAttribute('aria-checked', 'true');
  await second.click();
  await expect(chips).toHaveCount(1);

  await attach.click();
  await attachMenu.getByRole('menuitem', { name: 'All history…' }).click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toBeVisible();
  await expect(conversation).toBeVisible();
  await attach.click();
  await attachMenu.getByRole('menuitem', { name: 'New sketch' }).click();
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Sketch 1');
  await expect(chips).toHaveCount(1);
  await expect(chips).toContainText('Your sketch included');

  // One popover at a time: opening the picker from the keyboard closes the attach menu.
  const modes = page.getByRole('radiogroup', { name: 'Agent mode' });
  await attach.click();
  await picker.focus();
  await page.keyboard.press('Enter');
  await expect(modes).toBeVisible();
  await expect(attachMenu).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(modes).toBeHidden();

  // The picker opens, moves, chooses, and closes from the keyboard.
  await picker.focus();
  await page.keyboard.press('Enter');
  await expect(modes).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(modes.getByRole('radio', { name: 'Ask', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(modes.getByRole('radio', { name: 'Agent', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(modes).toBeHidden();
  await expect(picker).toBeFocused();
  await expect(picker).toHaveText('Agent');
  await expect(picker).toHaveAccessibleName('Mode: Agent. Edits files · asks first');
  await expect(picker).toHaveCSS('background-color', 'rgb(168, 98, 10)');
  await picker.hover();
  await expect(picker).toHaveClass(/MuiButton-colorWarning/);
  await page.mouse.move(0, 0);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(picker).toHaveCSS('background-color', 'rgb(224, 162, 82)');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(hint).toHaveText('Edits files · asks first');
  await page.keyboard.press('Enter');
  await expect(modes).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modes).toBeHidden();
  await expect(picker).toBeFocused();

  // A chosen mode survives a reload (Story 70).
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ensureConversationOpen(page);
  await expect(picker).toHaveText('Agent');

  // A phone uses a bottom bar beneath the full-width conversation.
  await page.setViewportSize({ width: 390, height: 844 });
  await ensureConversationOpen(page);
  const phoneBar = (await activityBar(page).boundingBox())!;
  const phoneConversation = (await conversation.boundingBox())!;
  expect(phoneConversation.width).toBe(390);
  expect(phoneBar.y).toBeGreaterThanOrEqual(phoneConversation.y + phoneConversation.height);
  await page.locator('.more-menu > button').click();
  await expect(page.locator('.desktop-picker-paper:visible').getByRole('group', { name: 'Theme' })).toBeVisible();
  await page.locator('.more-menu > button').click();
  await page.setViewportSize({ width: 1280, height: 720 });

  // Phone navigation selects History instead of the conversation.
  await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-2/);
  if (await activityView(page, 'History').getAttribute('aria-pressed') === 'true') await activityView(page, 'History').click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await ensureConversationOpen(page);
  await attach.click();
  await attachMenu.getByRole('menuitem', { name: 'All history…' }).click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toBeVisible();
  await expect(conversation).toHaveCount(0);
});

test('picks side-panel views from the activity bar, leaves focus, and reaches the Arena', async ({ page, request }) => {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as { checkouts: Array<{ id: string; name: string }> };
  const name = `Activity bar ${Date.now()}`;
  await request.post('/api/projects', { data: { name, checkoutIds: [checkouts.find((checkout) => checkout.name === 'alpha')!.id] } });
  await page.route('**/api/repository/status?*', (route) => route.fulfill({ json: { tree: { isRepository: true, files: [
    { path: 'one.ts', status: 'modified', staged: false, unstaged: true },
    { path: 'two.ts', status: 'untracked', staged: false, unstaged: true },
  ] } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?project=none');
  await page.locator('.project-search-trigger').click();
  await page.getByRole('option', { name: new RegExp(name) }).click();
  await startSession(page);

  // The header keeps identity and readiness; views, the Arena, and More moved to the bar.
  const header = page.locator('.app-header');
  await expect(header.getByRole('link', { name: /^(Arena|Inbox)$/ })).toHaveCount(0);
  await expect(header.getByRole('button', { name: /^(Repository|Arena|Inbox)/ })).toHaveCount(0);
  await expect(header.locator('details:not(.new-session-menu, .device-menu, .session-advanced-settings)')).toHaveCount(0);
  const bar = activityBar(page);
  await expect(bar.locator(':scope > :is(button, a), .more-menu > button')).toHaveCount(7);
  await expect(bar.getByRole('button', { name: 'Deputy', exact: true })).toBeVisible();
  await expect(activityView(page, 'Repository')).toHaveAccessibleName('Repository, 2 files');
  await expect(activityView(page, 'Repository').locator('.activity-badge')).toHaveText('2');
  await showCanvas(page);
  const [barBox, canvasBox] = await Promise.all([bar.boundingBox(), page.locator('.canvas-workspace').boundingBox()]);
  expect(barBox!.width).toBe(40);
  expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(canvasBox!.x + 1);
  await expect(page.locator('.canvas-top-actions').getByRole('button', { name: /History/ })).toHaveCount(0);

  // Each view toggles itself, and another view switches the panel.
  const sidePanel = page.locator('.repository-sidebar');
  await activityView(page, 'Repository').click();
  await expect(page.getByRole('complementary', { name: 'Repository' })).toBeVisible();
  await expect(sidePanel.getByRole('heading', { name: 'Repository' })).toBeVisible();
  await expect(sidePanel.getByRole('button', { name: /Close|History|Reports/ })).toHaveCount(0);
  await activityView(page, 'History').click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toBeVisible();
  await expect(activityView(page, 'Repository')).toHaveAttribute('aria-pressed', 'false');
  await expect(activityView(page, 'History')).toHaveAttribute('aria-pressed', 'true');

  // Focus mode hides the panel; pressing its view shows it again instead of closing it unseen.
  await page.getByRole('button', { name: 'Maximize Canvas', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toBeHidden();
  await expect(activityView(page, 'History')).toHaveAttribute('aria-pressed', 'false');
  await activityView(page, 'History').click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toBeVisible();
  await expect(page.locator('.app-shell')).not.toHaveClass(/maximized-canvas/);
  await activityView(page, 'History').click();
  await expect(page.getByRole('complementary', { name: 'Canvas history' })).toBeHidden();

  // More opens beside the bar and stays on screen.
  const more = page.locator('.more-menu');
  await more.locator(':scope > button').click();
  const menu = page.locator('.desktop-picker-paper:visible');
  await expect(menu.getByRole('group', { name: 'Theme' })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Export session' })).toBeVisible();
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.x).toBeGreaterThanOrEqual(barBox!.x + barBox!.width);
  expect(menuBox.y).toBeGreaterThanOrEqual(0);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(900);
  await more.locator(':scope > button').click();

  // The Arena and the Inbox are pages until they become side-panel views; the open one is marked.
  await bar.getByRole('link', { name: 'Arena', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Arena' })).toBeVisible();
  await expect(bar.getByRole('link', { name: 'Arena', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(bar.getByRole('button', { name: /^(Repository|History)/ })).toHaveCount(0);
  await bar.getByRole('link', { name: /^Inbox/ }).click();
  await expect(page).toHaveURL(/\/arena\/inbox$/);
  await expect(bar.getByRole('link', { name: /^Inbox/ })).toHaveAttribute('aria-current', 'page');
  await expect(bar.getByRole('link', { name: 'Arena', exact: true })).not.toHaveAttribute('aria-current', /.+/);
});

test('opens and hides the canvas for a wide conversation, and never hides it with the conversation', async ({ page, request }) => {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as { checkouts: Array<{ id: string; name: string }> };
  const name = `Canvas toggle ${Date.now()}`;
  await request.post('/api/projects', { data: { name, checkoutIds: [checkouts.find((checkout) => checkout.name === 'alpha')!.id] } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?project=none');
  await page.locator('.project-search-trigger').click();
  await page.getByRole('option', { name: new RegExp(name) }).click();
  await startSession(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await conversation.locator('textarea').fill('Draw a simple architecture');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Canvas', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await conversation.getByRole('button', { name: 'Open on canvas', exact: true }).first().click();
  await expect(page.locator('.mermaid-layer svg')).toBeVisible();
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/);

  const layout = page.getByRole('group', { name: 'Layout' });
  const canvasToggle = layout.getByRole('button', { name: 'Canvas', exact: true });
  await expect(layout.getByRole('button')).toHaveCount(2);
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(conversationToggle(page)).toHaveAttribute('aria-pressed', 'true');
  // The Conversation icon is the conversation's one close control.
  await expect(conversation.getByRole('button', { name: /^Close/ })).toHaveCount(0);

  // A mark drawn before hiding the canvas returns with it; a drawing shortcut pressed while it is
  // hidden does nothing, because the hidden canvas is not mounted.
  await closeConversation(page);
  await page.getByRole('button', { name: 'Pen (P)' }).click();
  const ink = (await page.locator('svg.ink-layer').boundingBox())!;
  await page.mouse.move(ink.x + ink.width * .3, ink.y + ink.height * .3);
  await page.mouse.down();
  await page.mouse.move(ink.x + ink.width * .5, ink.y + ink.height * .5, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('[data-mark-id]')).toHaveCount(1);

  // Hiding the canvas opens the conversation, which reads in a centred column of up to 760px.
  await canvasToggle.click();
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(conversation).toBeVisible();
  await expect(page.locator('.app-shell')).toHaveClass(/canvas-hidden/);
  await expect(page.locator('.canvas-workspace')).toHaveCSS('display', 'none');
  await expect(page.getByRole('tabpanel')).toHaveCount(0);
  await expect(page.locator('.diagram-canvas-shell')).toHaveCount(0);
  await expect(conversation).toHaveCSS('border-left-width', '0px');
  await expect(page.getByRole('separator', { name: 'Resize conversation panel' })).toHaveCount(0);
  const [pane, composer] = await Promise.all([conversation.boundingBox(), conversation.locator('.instruction-composer').boundingBox()]);
  expect(pane!.x).toBe(48);
  expect(pane!.width).toBe(1440 - 48 - 4);
  expect(composer!.width).toBeLessThanOrEqual(760);
  expect(Math.abs(composer!.x + composer!.width / 2 - (pane!.x + pane!.width / 2))).toBeLessThan(2);
  await canvasToggle.press('r');
  await expect(conversation.locator('textarea')).toHaveValue('');

  // Closing the conversation brings the canvas back: the two are never hidden together.
  await closeConversation(page);
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.mermaid-layer svg')).toBeVisible();
  await expect(page.locator('[data-mark-id]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Rectangle (R)' })).toHaveAttribute('aria-pressed', 'false');
  await openConversation(page);
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'true');

  // A hidden canvas is device layout that survives a reload; showing it again fits the new width.
  await canvasToggle.click();
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Conversation' })).toBeVisible();
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'false');
  await canvasToggle.click();
  await expect(page.locator('.mermaid-layer svg')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('.canvas-stage')!.getBoundingClientRect();
    const diagram = document.querySelector<HTMLElement>('.mermaid-layer')!.getBoundingClientRect();
    return diagram.left >= stage.left && diagram.right <= stage.right && diagram.width > stage.width / 3;
  })).toBe(true);

  // Returning at a different width, a fitted view fits the canvas it returns to.
  await canvasToggle.click();
  await activityView(page, 'Repository').click();
  await canvasToggle.click();
  await expect(page.getByRole('complementary', { name: 'Repository' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>('.canvas-stage')!.getBoundingClientRect();
    const diagram = document.querySelector<HTMLElement>('.mermaid-layer')!.getBoundingClientRect();
    return diagram.left >= stage.left && diagram.right <= stage.right;
  })).toBe(true);
  await activityView(page, 'Repository').click();

  // Opening a diagram or starting a sketch from the conversation brings a hidden canvas back.
  await canvasToggle.click();
  await conversation.getByRole('button', { name: 'Open on canvas' }).first().click();
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.mermaid-layer svg')).toBeVisible();
  await canvasToggle.click();
  await conversation.getByLabel('Attach', { exact: true }).click();
  await page.getByRole('menu', { name: 'Attach to the next instruction' }).getByRole('menuitem', { name: 'New sketch' }).click();
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Sketch 1');
  await conversation.getByRole('button', { name: 'Open on canvas' }).first().click();
  await expect(page.locator('.canvas-titleblock strong')).toHaveText('Diagram 1');

  // Focus mode gives way to a hidden canvas instead of blanking the shell.
  await page.getByRole('button', { name: 'Maximize Canvas', exact: true }).click();
  await canvasToggle.click();
  await expect(conversation).toBeVisible();
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'false');

  // Where one dock fits beside the canvas, both panels still fit beside a hidden one.
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-1/);
  await activityView(page, 'Repository').click();
  await expect(page.getByRole('complementary', { name: 'Repository' })).toBeVisible();
  await expect(conversation).toBeVisible();
  await canvasToggle.click();
  await expect(page.getByRole('complementary', { name: 'Repository' })).toBeHidden();
  await expect(conversation).toBeVisible();
  await expect(page.locator('.mermaid-layer svg')).toBeVisible();

  // Below the one-dock band only the selected full-width module shows.
  await canvasToggle.click();
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(page.locator('.app-shell')).toHaveClass(/dock-capacity-0/);
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.mermaid-layer svg')).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(canvasToggle).toHaveAttribute('aria-pressed', 'false');
  await canvasToggle.click();

  // A closed conversation carries its pending approval on its icon.
  await chooseMode(conversation, 'Agent');
  await conversation.locator('textarea').fill('Make one approved edit.');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conversation.getByRole('region', { name: 'Pending approvals', exact: true })).toBeVisible();
  await expect(conversationToggle(page)).toHaveAccessibleName('Conversation');
  await closeConversation(page);
  await expect(conversationToggle(page)).toHaveAccessibleName('Conversation, 1 action waiting for your approval');
  await expect(conversationToggle(page).locator('.layout-badge')).toHaveText('1');
  await expect(conversationToggle(page).locator('.layout-badge')).toHaveCSS('background-color', 'rgb(168, 98, 10)');
  await openConversation(page);
  await conversation.getByRole('button', { name: 'Deny' }).click();
  await expect(page.locator('.run-ribbon')).toHaveClass(/idle/);
});

for (const panel of ['conversation', 'repository'] as const) {
  test(`resizes the ${panel} panel up to 80% and restores its wide preference`, async ({ page, request }) => {
    await page.setViewportSize({ width: 2400, height: 900 });
    await openAlphaProject(page, request, `Wide ${panel}`);
    await showCanvas(page);
    if (panel === 'repository') {
      await closeConversation(page);
      await openRepositoryPanel(page);
    }
    const separator = page.getByRole('separator', { name: `Resize ${panel} panel` });
    const surface = page.getByRole('complementary', { name: panel === 'repository' ? 'Repository' : 'Conversation' });
    await expect(separator).toHaveAttribute('aria-valuemax', '1920');
    // Drag beyond the maximum in each direction of growth, then check keyboard resizing too.
    const box = (await separator.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(panel === 'repository' ? 2399 : 1, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(separator).toHaveAttribute('aria-valuenow', '1920');
    await expect(surface).toHaveCSS('width', '1920px');
    await separator.press('Home');
    await separator.press('End');
    await expect(separator).toHaveAttribute('aria-valuenow', '1920');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('code-ai:panel-widths'))).toContain(`"${panel}Width":1920`);
    await page.reload();
    await expect(surface).toHaveCSS('width', '1920px');
    // A narrow window preserves the canvas minimum without overwriting the preferred width.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(surface).toHaveCSS('width', '1024px');
    await expect(page.locator('.canvas-workspace')).toHaveCSS('width', '360px');
    await page.setViewportSize({ width: 2400, height: 900 });
    await expect(surface).toHaveCSS('width', '1920px');
    // Resizing starts at the visible width, even when the stored preference is much larger.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(surface).toHaveCSS('width', '1024px');
    await separator.press(panel === 'repository' ? 'ArrowLeft' : 'ArrowRight');
    await expect(surface).toHaveCSS('width', '1016px');
    const narrowBox = (await separator.boundingBox())!;
    const x = narrowBox.x + narrowBox.width / 2;
    const y = narrowBox.y + narrowBox.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (panel === 'repository' ? -16 : 16), y, { steps: 2 });
    await page.mouse.up();
    await expect(surface).toHaveCSS('width', '1000px');
  });
}

test('docks only the panels that fit the live shell width', async ({ page, request }) => {
  // Either dock must fit beside the canvas and gutters: one dock from 740, two from 1008.
  await page.setViewportSize({ width: 1008, height: 720 });
  await openAlphaProject(page, request, 'Dock widths');
  await openRepositoryPanel(page);
  if (await conversationToggle(page).getAttribute('aria-pressed') === 'true') await closeConversation(page);
  await openConversation(page);

  const shell = page.locator('.app-shell');
  const repository = page.getByRole('complementary', { name: 'Repository' });
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await expect(shell).toHaveClass(/dock-capacity-2/);
  await page.setViewportSize({ width: 1007, height: 720 });
  await expect(shell).toHaveClass(/dock-capacity-1/);
  await page.setViewportSize({ width: 740, height: 720 });
  await expect(shell).toHaveClass(/dock-capacity-1/);
  await expect(conversation).toBeVisible();
  await expect(repository).toBeHidden();

  // At one-panel capacity, the newly opened repository replaces the conversation column.
  await activityView(page, 'Repository').click();
  await expect(repository).toBeVisible();
  await expect(conversation).toBeHidden();

  // Below one-dock capacity navigation selects one full-width surface.
  await page.setViewportSize({ width: 739, height: 720 });
  await expect(shell).toHaveClass(/dock-capacity-0/);
  await page.setViewportSize({ width: 600, height: 720 });
  await openConversation(page);
  await expect(repository).toBeHidden();
  await expect(conversation).toBeVisible();
  await expect(conversation).toHaveCSS('width', '600px');
  await expect(page.getByRole('separator', { name: 'Resize conversation panel' })).toHaveCount(0);
  await selectWorkspaceView(page, /^Repository/);
  await expect(repository).toBeVisible();
  await expect(conversation).toBeHidden();
  await expect(repository).toHaveCSS('width', '600px');
  const more = page.locator('.more-menu');
  await more.locator(':scope > button').click();
  const menuBox = (await page.locator('.desktop-picker-paper:visible').boundingBox())!;
  expect(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('.desktop-picker-paper')),
    [menuBox.x + menuBox.width / 2, menuBox.y + menuBox.height / 2])).toBe(true);
  await more.locator(':scope > button').click();

  // Widening restores both as columns while retaining at least 360px for the canvas.
  await page.setViewportSize({ width: 1100, height: 720 });
  await expect(shell).toHaveClass(/dock-capacity-2/);
  await openConversation(page);
  const [repositoryBox, canvasBox, conversationBox] = await Promise.all([
    repository.boundingBox(),
    page.locator('.canvas-workspace').boundingBox(),
    conversation.boundingBox(),
  ]);
  expect(repositoryBox).not.toBeNull();
  expect(canvasBox).not.toBeNull();
  expect(conversationBox).not.toBeNull();
  expect(canvasBox!.width).toBeGreaterThanOrEqual(360);
  expect(repositoryBox!.x + repositoryBox!.width).toBeLessThanOrEqual(canvasBox!.x + 1);
  expect(canvasBox!.x + canvasBox!.width).toBeLessThanOrEqual(conversationBox!.x + 1);
});

test('switches themes, repaints Mermaid, and keeps attachment composites light', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('code-ai:theme', 'dark'));
  await page.goto('/?project=none');

  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.locator('.more-menu > button').click();
  await expect(page.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  await startSession(page);
  await ensureRepository(page);
  await ensureConversationOpen(page);
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  const composer = conversation.locator('textarea');
  await composer.fill('Draw a simple architecture');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await conversation.getByRole('button', { name: 'Open on canvas', exact: true }).first().click();
  await expect(page.locator('.mermaid-layer[data-mermaid-theme="dark"] svg')).toBeVisible();
  await expect(conversation.locator('.diagram-card-svg[data-mermaid-theme="dark"] svg')).toBeVisible();
  await expect(page.locator('.tool-timeline')).toHaveCount(0);

  await closeConversation(page);
  await page.getByRole('button', { name: 'Pen (P)' }).click();
  const ink = page.locator('svg.ink-layer');
  const box = await ink.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * 0.3, box!.y + box!.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Pointer (V)' }).click();
  await page.mouse.move(box!.x + box!.width * 0.55, box!.y + box!.height * 0.55);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.65, box!.y + box!.height * 0.62);
  await page.mouse.up();
  const transformBeforeThemeChange = await page.locator('.diagram-scene').getAttribute('style');
  await expect(page.locator('[data-mark-id]')).toHaveCount(1);

  await openConversation(page);
  const darkSvg = await page.locator('.mermaid-layer svg').evaluate((element) => element.outerHTML);
  await fromMoreMenu(page, 'Light');
  await expect(root).toHaveAttribute('data-theme', 'light');
  expect(await root.evaluate((element) => getComputedStyle(element).colorScheme)).toBe('light');
  await expect(page.locator('.mermaid-layer[data-mermaid-theme="light"] svg')).toBeVisible();
  await expect(conversation.locator('.diagram-card-svg[data-mermaid-theme="light"] svg')).toBeVisible();
  const lightSvg = await page.locator('.mermaid-layer svg').evaluate((element) => element.outerHTML);
  expect(lightSvg).not.toBe(darkSvg);
  await expect(page.locator('.diagram-scene')).toHaveAttribute('style', transformBeforeThemeChange!);
  await expect(page.locator('[data-mark-id]')).toHaveCount(1);

  for (const lightTheme of ['steel', 'sand']) {
    await page.locator('.more-menu > button').click();
    await page.getByRole('combobox', { name: 'Light palette' }).selectOption(lightTheme);
    await page.locator('.more-menu > button').click();
    await expect(root).toHaveAttribute('data-appearance', lightTheme);
    await expect(page.locator(`.mermaid-layer[data-mermaid-theme="${lightTheme}"] svg`)).toBeVisible();
    await expect(conversation.locator(`.diagram-card-svg[data-mermaid-theme="${lightTheme}"] svg`)).toBeVisible();
    expect(await page.locator('.mermaid-layer svg').evaluate(element => element.outerHTML)).not.toBe(lightSvg);
    await expect(page.locator('.diagram-scene')).toHaveAttribute('style', transformBeforeThemeChange!);
    await expect(page.locator('[data-mark-id]')).toHaveCount(1);
  }
  await page.locator('.more-menu > button').click();
  await page.getByRole('combobox', { name: 'Light palette' }).selectOption('light');
  await page.locator('.more-menu > button').click();

  await fromMoreMenu(page, 'System');
  await expect(root).not.toHaveAttribute('data-theme', /.+/);
  await expect(page.locator('.mermaid-layer[data-mermaid-theme="dark"] svg')).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).not.toHaveAttribute('data-theme', /.+/);
  await expect(page.locator('.mermaid-layer[data-mermaid-theme="light"] svg')).toBeVisible();

  await fromMoreMenu(page, 'Dark');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await root.evaluate((element) => getComputedStyle(element).colorScheme)).toBe('dark');
  const requestPromise = page.waitForRequest((request) => request.url().endsWith('/api/agent/message'));
  await composer.fill('Explain the attached diagram briefly');
  await conversation.getByRole('button', { name: 'Send' }).click();
  const request = await requestPromise;
  const payload = request.postDataJSON() as { diagramAttachments: Array<{ compositePngDataUrl?: string }> };
  const composite = payload.diagramAttachments[0]?.compositePngDataUrl;
  expect(composite).toMatch(/^data:image\/png;base64,/);
  const cornerPixel = await page.evaluate(async (dataUrl) => {
    const image = new Image();
    image.src = dataUrl!;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }, composite);
  expect(cornerPixel[0] + cornerPixel[1] + cornerPixel[2]).toBeGreaterThan(700);
  expect(cornerPixel[3]).toBe(255);
  await expect(page.locator('.mermaid-layer[data-mermaid-theme="dark"] svg')).toBeVisible();
  await expect(page.locator('.tool-timeline')).toHaveCount(0);

  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.locator('.more-menu > button').click();
  await expect(page.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('.mermaid-layer[data-mermaid-theme="dark"] svg')).toBeVisible();

  const blockedContext = await page.context().browser()!.newContext({ colorScheme: 'dark' });
  await blockedContext.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new DOMException('Storage blocked'); };
    Storage.prototype.setItem = () => { throw new DOMException('Storage blocked'); };
  });
  const blockedPage = await blockedContext.newPage();
  await blockedPage.goto('/');
  await expect(blockedPage.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  await blockedPage.locator('.more-menu > button').click();
  await expect(blockedPage.getByRole('button', { name: 'System', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await blockedPage.keyboard.press('Escape');
  await fromMoreMenu(blockedPage, 'Dark');
  await expect(blockedPage.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  await blockedPage.locator('.more-menu > button').click();
  await expect(blockedPage.getByRole('button', { name: 'System', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await blockedPage.keyboard.press('Escape');
  await blockedContext.close();
});
