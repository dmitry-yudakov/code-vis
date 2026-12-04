import { startWithMessage } from './first-message';
import { sessionTab, selectedSessionId } from './session-tabs';
import { expect, test } from '@playwright/test';
import { openMachineSettings } from './machine-settings';
import { showSessionSettings } from './workspace-navigation';

test.beforeEach(async ({ request, baseURL }) => {
  const response = await request.patch('/api/execution/docker', {
    headers: { Origin: baseURL! }, data: { enabled: false },
  });
  expect(response.ok(), await response.text()).toBe(true);
});

test.afterEach(async ({ request, baseURL }) => {
  await request.patch('/api/execution/docker', {
    headers: { Origin: baseURL! }, data: { enabled: false },
  });
});

test('Local remains the creation default and Docker cannot be selected while disabled', async ({ page, request }) => {
  await page.goto('/arena');
  const settings = await openMachineSettings(page);
  await expect(page.getByRole('checkbox', { name: 'Enable Docker' })).not.toBeChecked();
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Execution', exact: true })).toHaveCount(0);
  const response = await request.post('/api/sessions', { data: { provider: 'claude', execution: 'docker', checkoutId: 'unavailable' } });
  expect(response.ok()).toBe(false);
  await page.goto('/?project=none');
  await page.locator('.new-session-menu > button').click();
  await expect(page.locator('.desktop-picker-paper option[value="docker"]')).toHaveJSProperty('disabled', true);
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Enable Docker in Machine settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Machine settings' })).toBeVisible();
});

test('Docker can be enabled without restarting, persists on reload, and disabling restores Local', async ({ page, request }, testInfo) => {
  await page.goto('/arena');
  const dialog = await openMachineSettings(page);
  const toggle = page.getByRole('checkbox', { name: 'Enable Docker' });
  const settings = page.getByRole('region', { name: 'Docker execution', exact: true });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(settings.getByText('Setup needed', { exact: true })).toBeVisible();
  await expect(settings.getByText('npm run docker:provision', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Setup and sign-in' }).click();
  await expect(settings.getByText('npm run docker:login -- claude', { exact: true })).toBeVisible();
  await expect(settings.getByText('npm run docker:login -- codex', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('docker-setup.png'), fullPage: true });
  await settings.getByRole('button', { name: 'Check again' }).click();
  await expect(toggle).toBeChecked();
  await page.reload();
  await openMachineSettings(page);
  await expect(toggle).toBeChecked();
  expect((await (await request.get('/api/health')).json()).executions.docker.enabled).toBe(true);
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New session', exact: true });
  await create.getByRole('button', { name: 'Settings', exact: true }).click();
  await create.getByRole('textbox', { name: 'First message' }).fill('Inspect this checkout.');
  await create.getByLabel('Repository', { exact: true }).selectOption({ label: 'alpha' });
  const execution = create.getByRole('combobox', { name: 'Execution', exact: true });
  await expect(execution).toHaveValue('local');
  await execution.selectOption('docker');
  await expect(page.getByRole('button', { name: 'Start in background' })).toBeDisabled();
  await create.getByRole('button', { name: 'Close setup', exact: true }).click();
  await openMachineSettings(page);
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(execution).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start in background' })).toBeEnabled();
  const rejected = await request.post('/api/sessions', { data: { provider: 'claude', execution: 'docker' } });
  expect(rejected.status()).toBe(409);
  await page.reload();
  await openMachineSettings(page);
  await expect(toggle).not.toBeChecked();
});

test('failed saves remain visible and do not change the saved toggle', async ({ page }) => {
  await page.route('**/api/execution/docker', (route) => route.fulfill({
    status: 503, json: { error: 'Could not save Docker settings.' },
  }));
  await page.goto('/arena');
  await openMachineSettings(page);
  const toggle = page.getByRole('checkbox', { name: 'Enable Docker' });
  await toggle.click();
  await expect(page.getByRole('region', { name: 'Docker execution', exact: true }).getByRole('alert')).toHaveText('Could not save Docker settings.');
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
});

test('Docker creation explains direct edits and an unavailable backend cannot create a session', async ({ page }) => {
  let ready = false;
  await page.route('**/api/health', async (route) => {
    const upstream = await route.fetch();
    const body = await upstream.json();
    const docker = ready
      ? { available: true, authenticated: 'unknown', supportedModes: ['ask', 'plan', 'agent'] }
      : { available: false, authenticated: 'unknown', supportedModes: [], message: 'Docker is unavailable or has not been provisioned.' };
    body.executions = {
      local: { enabled: true, providers: body.providers },
      docker: { enabled: true, providers: { claude: docker, codex: docker } },
    };
    await route.fulfill({ response: upstream, json: body });
  });
  await page.goto('/arena');
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New session', exact: true });
  await create.getByRole('button', { name: 'Settings', exact: true }).click();
  await create.getByRole('textbox', { name: 'First message' }).fill('Inspect this checkout.');
  await create.getByLabel('Repository', { exact: true }).selectOption({ label: 'alpha' });
  const execution = create.getByRole('combobox', { name: 'Execution', exact: true });
  await expect(execution).toHaveValue('local');
  await execution.selectOption('docker');
  await expect(page.getByText('Agent edits this repository directly and runs commands without individual approvals. Mounted files, including ignored files, are accessible.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start in background' })).toBeDisabled();
  await expect(page.getByRole('dialog', { name: 'New session', exact: true }).getByText('Docker is unavailable or has not been provisioned.', { exact: true })).toBeVisible();
  await execution.selectOption('local');
  await expect(page.getByRole('button', { name: 'Start in background' })).toBeEnabled();
  ready = true;
  await create.getByRole('button', { name: 'Close setup', exact: true }).click();
  const dialog = await openMachineSettings(page);
  const settings = page.getByRole('region', { name: 'Docker execution', exact: true });
  await settings.getByRole('button', { name: 'Check again' }).click();
  await expect(settings.getByText('Ready', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(execution).toHaveValue('local');
  await execution.selectOption('docker');
  await page.getByRole('dialog').getByLabel('Project', { exact: true }).selectOption('');
  await page.getByRole('dialog').getByLabel('Repository', { exact: true }).selectOption({ label: 'alpha' });
  await expect(page.getByRole('button', { name: 'Start in background' })).toBeEnabled();
});

// Real session storage and binding admission, with only Docker execution/readiness represented by
// fixtures. Browser coverage never starts a Docker container or accesses provider credentials.
type Scope = import('@playwright/test').Page | import('@playwright/test').Locator;

/** The execution line under the composer names where the session runs. */
function execution(scope: Scope) {
  return scope.getByLabel(/^Execution: /);
}

/** Its menu holds the one way to continue in the other execution. */
async function continuation(scope: Scope, target: 'Docker' | 'Local') {
  await showSessionSettings(scope);
  await execution(scope).click();
  const page = 'page' in scope ? scope.page() : scope;
  return page.getByRole('menu', { name: 'Execution' }).getByRole('menuitem', { name: `Continue in ${target}…`, exact: true });
}

async function continueIn(scope: Scope, target: 'Docker' | 'Local') {
  await (await continuation(scope, target)).click();
  const page = 'page' in scope ? scope.page() : scope;
  const sourceUrl = page.url();
  const setup = page.getByRole('dialog', { name: 'New session' });
  await expect(setup.getByRole('textbox', { name: 'First message' })).toBeEmpty();
  await expect(setup.getByRole('button', { name: 'Start session', exact: true })).toBeDisabled();
  await startWithMessage(page, 'Continue reviewing the checkout.');
  await expect(page).toHaveURL(url => url.searchParams.has('session') && url.href !== sourceUrl);
}

async function expectContinuationDisabled(scope: Scope, target: 'Docker' | 'Local') {
  await expect(await continuation(scope, target)).toBeDisabled();
  await execution(scope).press('Escape');
  const page = 'page' in scope ? scope.page() : scope;
  await expect(page.getByRole('menu', { name: 'Execution' })).toBeHidden();
}

async function dockerUiFixture(page: import('@playwright/test').Page, request: import('@playwright/test').APIRequestContext,
  readiness = { localAvailable: true, dockerReady: true }) {
  const { checkouts } = await (await request.get('/api/checkouts')).json();
  const projectResponse = await request.post('/api/projects', {
    data: { name: `Docker UI ${Date.now()}`, checkoutIds: [checkouts[0].id] },
  });
  expect(projectResponse.ok(), await projectResponse.text()).toBe(true);
  const { project } = await projectResponse.json();
  const createdSessionIds = new Set<string>();
  const dockerSessionIds = new Set<string>();
  const creations: Array<{ provider: string; execution: string; projectId?: string; checkoutId?: string; sourceSessionId?: string }> = [];
  const failures = { create: false, wait: undefined as Promise<void> | undefined };
  await page.route('**/api/projects', async (route) => {
    if (route.request().method() === 'GET') await route.fulfill({ json: { projects: [project] } });
    else await route.continue();
  });
  await page.route('**/api/health', async (route) => {
    const upstream = await route.fetch();
    const body = await upstream.json();
    if (!readiness.localAvailable) {
      for (const provider of Object.values(body.providers) as Array<{ available: boolean; supportedModes: string[] }>) {
        provider.available = false;
        provider.supportedModes = [];
      }
    }
    const docker = readiness.dockerReady
      ? { available: true, authenticated: 'unknown', supportedModes: ['ask', 'plan', 'agent'] }
      : { available: false, authenticated: 'unknown', supportedModes: [], message: 'Docker is unavailable or has not been provisioned.' };
    body.executions = { local: { enabled: true, providers: body.providers }, docker: { enabled: true, providers: { claude: docker, codex: docker } } };
    await route.fulfill({ response: upstream, json: body });
  });
  await page.route(/\/api\/sessions(?:[/?]|$)/, async (route) => {
    const create = route.request().method() === 'POST' && new URL(route.request().url()).pathname === '/api/sessions';
    if (create && failures.wait) await failures.wait;
    if (create && failures.create) {
      await route.fulfill({ status: 409, json: { error: 'Repository is no longer available.' } });
      return;
    }
    const input = create ? route.request().postDataJSON() : undefined;
    if (input) creations.push(input);
    const response = await route.fetch(input ? { postData: JSON.stringify({ ...input, checkoutId: undefined, execution: 'local' }) } : {});
    const body = await response.json();
    if (create && body.session) createdSessionIds.add(body.session.id);
    if (new URL(route.request().url()).searchParams.get('loose') === 'true' && body.sessions) {
      body.sessions = body.sessions.filter((session: { id: string }) => createdSessionIds.has(session.id));
    }
    if (input?.checkoutId && body.session) {
      const bound = await request.put(`/api/sessions/${body.session.id}/repositories`, { data: {
        expectedRevision: body.session.revision,
        repositories: [{ ...project.repositories[0], checkoutId: input.checkoutId }],
      } });
      expect(bound.ok(), await bound.text()).toBe(true);
      body.session = (await bound.json()).session;
    }
    if (input?.execution === 'docker' && body.session) dockerSessionIds.add(body.session.id);
    for (const session of body.sessions || (body.session ? [body.session] : [])) {
      if (dockerSessionIds.has(session.id)) session.execution = 'docker';
    }
    await route.fulfill({ response, json: body });
  });
  return { project, checkouts, creations, failures };
}

test('project creation offers Docker without a host provider and keeps the selected project', async ({ page, request }, testInfo) => {
  const readiness = { localAvailable: false, dockerReady: false };
  const { project, creations } = await dockerUiFixture(page, request, readiness);
  await page.goto(`/?project=${project.id}`);
  await page.locator('.new-session-menu > button').click();
  const form = page.getByRole('form', { name: 'Create project session' });
  await expect(form.getByRole('button', { name: 'Write first message' })).toBeDisabled();
  await form.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('docker');
  await expect(form.getByRole('button', { name: 'Open Docker setup' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Write first message' })).toBeDisabled();
  readiness.dockerReady = true;
  await page.reload();
  await page.locator('.new-session-menu > button').click();
  await form.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('docker');
  await expect(form.getByRole('group', { name: 'Provider', exact: true }).getByRole('button', { name: 'Claude', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await form.getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review this checkout.');
  const conversation = page.getByRole('complementary', { name: 'Conversation', exact: true });
  await showSessionSettings(conversation);
  await expect(execution(conversation)).toHaveText('Docker');
  await expect(page.locator('.project-search-trigger')).toContainText(project.name);
  expect(creations[0]).toMatchObject({ provider: 'claude', execution: 'docker', projectId: project.id, checkoutMode: 'current' });
  await expectContinuationDisabled(conversation, 'Local');
  await page.locator('.new-session-menu > button').click();
  const picker = page.locator('.desktop-picker-paper:visible');
  await expect(picker.getByRole('combobox', { name: 'Execution', exact: true })).toHaveValue('docker');
  await expect(picker.getByRole('button', { name: 'Write first message' })).toBeEnabled();
  await picker.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('local');
  await expect(picker.getByRole('button', { name: 'Write first message' })).toBeDisabled();
  await picker.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('docker');
  await picker.getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review the current checkout.');
  await expect(page.getByRole('tablist', { name: 'Open session views', exact: true }).getByRole('tab')).toHaveCount(2);
  expect(creations[1].projectId).toBe(project.id);
  expect(creations[1].execution).toBe('docker');
  await page.screenshot({ path: testInfo.outputPath('docker-project-session.png'), fullPage: true });
});

test('continuation opens fresh sessions in both directions with an editable recap and preserves source drafts', async ({ page, request }) => {
  const { project, creations } = await dockerUiFixture(page, request);
  await page.goto(`/?project=${project.id}`);
  await page.locator('.new-session-menu > button').click();
  await page.getByRole('form', { name: 'Create project session' }).getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review this checkout.');
  const conversation = page.getByRole('complementary', { name: 'Conversation', exact: true });
  await showSessionSettings(conversation);
  await expect(execution(conversation)).toHaveText('Local');
  const sourceId = await selectedSessionId(page);
  await conversation.locator('textarea').fill('Remember this source request for the next session.');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expectContinuationDisabled(conversation, 'Docker');
  await expect(conversation.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  const sourceBefore = (await (await request.get(`/api/sessions/${sourceId}`)).json()).session;
  const draft = 'Unsent original draft. '.repeat(100);
  await conversation.locator('textarea').fill(draft);
  await continueIn(conversation, 'Docker');
  await showSessionSettings(conversation);
  await expect(execution(conversation)).toHaveText('Docker');
  const dockerId = await selectedSessionId(page);
  expect(dockerId).not.toBe(sourceId);
  expect(creations[1]).toMatchObject({ provider: 'claude', execution: 'docker', sourceSessionId: sourceId });
  const continuedMessage = conversation.locator('.chat-message.user').first();
  await expect(continuedMessage).toContainText('Continue reviewing the checkout.');
  await expect(continuedMessage).toContainText('Remember this source request');
  await expect(continuedMessage).toContainText('Unsent original draft.');
  expect((await (await request.get(`/api/sessions/${sourceId}`)).json()).session).toEqual(sourceBefore);
  expect((await (await request.get(`/api/sessions/${dockerId}`)).json()).session.repositories).toEqual(sourceBefore.repositories);
  await expect.poll(async () => (await (await request.get('/api/agent/runs')).json()).active).toEqual([]);
  await conversation.locator('textarea').fill('Edited recap for Local.');
  await continueIn(conversation, 'Local');
  await showSessionSettings(conversation);
  await expect(execution(conversation)).toHaveText('Local');
  expect(creations[2]).toMatchObject({ provider: 'claude', execution: 'local', sourceSessionId: dockerId });
  await expect(conversation.locator('.chat-message.user').first()).toContainText('Edited recap for Local.');
  await sessionTab(page, sourceId).click();
  await expect(conversation.locator('textarea')).toHaveValue(draft);
});

test('a new Docker session never inherits Agent, and continuing carries the agent\'s own model', async ({ page, request }) => {
  const { project } = await dockerUiFixture(page, request);
  await page.goto(`/?project=${project.id}`);
  await page.locator('.new-session-menu > button').click();
  await page.getByRole('form', { name: 'Create project session' }).getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review this checkout.');
  const conversation = page.getByRole('complementary', { name: 'Conversation', exact: true });
  const executionLine = execution(conversation);
  await showSessionSettings(conversation);
  await expect(executionLine).toHaveText('Local');
  const localId = await selectedSessionId(page);
  const modePicker = conversation.getByLabel(/^Mode: /);
  const menu = conversation.locator('.model-menu');
  const choose = async (model: string, effort: string) => {
    await menu.locator(':scope > button').click();
    await page.getByRole('radiogroup', { name: 'Model' }).getByRole('radio', { name: model, exact: true }).click();
    await page.getByRole('radiogroup', { name: 'Effort' }).getByRole('radio', { name: effort, exact: true }).click();
    await menu.locator(':scope > button').click();
  };

  // The main agent's own choice differs from Claude's last choice, which the reviewer made.
  await modePicker.click();
  await page.getByRole('radiogroup', { name: 'Agent mode' }).getByRole('radio', { name: 'Agent', exact: true }).click();
  await expect(modePicker).toHaveText('Agent');
  await choose('Opus', 'High');
  const agents = conversation.getByRole('button', { name: 'Session agents', exact: true });
  await agents.click();
  await page.getByRole('button', { name: 'Add participant', exact: true }).click();
  await page.locator('.desktop-picker-paper:visible').getByLabel('Role').selectOption('reviewer');
  await page.locator('.desktop-picker-paper:visible').getByRole('button', { name: 'Add agent', exact: true }).click();
  await expect(agents).toContainText('Claude Reviewer');
  await choose('Sonnet', 'Low');
  await agents.click();
  await page.locator('.desktop-picker-paper:visible .participant-row').getByRole('button').filter({ hasText: 'Main' }).click();
  await expect(menu.locator(':scope > button')).toHaveText('Opus · High');

  // Docker Agent edits without approvals, so a Docker session starts in Ask although Agent was last.
  await page.locator('.new-session-menu > button').click();
  const picker = page.locator('.desktop-picker-paper:visible');
  await picker.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('docker');
  await picker.getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review the current checkout.');
  await expect(page).toHaveURL(url => url.searchParams.has('session') && url.searchParams.get('session') !== localId);
  await showSessionSettings(conversation);
  await expect(executionLine).toHaveText('Docker');
  await expect(modePicker).toHaveText('Ask');

  // The Docker worker lists no models here, yet the round trip brings the main agent's own choice back.
  await sessionTab(page, localId).click();
  await expect(page).toHaveURL(url => url.searchParams.get('session') === localId);
  await showSessionSettings(conversation);
  await expect(executionLine).toHaveText('Local');
  await continueIn(conversation, 'Docker');
  await showSessionSettings(conversation);
  await expect(executionLine).toHaveText('Docker');
  await expect(modePicker).toHaveText('Ask');
  await continueIn(conversation, 'Local');
  await showSessionSettings(conversation);
  await expect(executionLine).toHaveText('Local');
  await expect(menu.locator(':scope > button')).toHaveText('Opus · High');
});

test('loose Docker creation selects a checkout and failed creation keeps its options open', async ({ page, request }) => {
  const { checkouts, creations, failures } = await dockerUiFixture(page, request);
  await page.goto('/?project=none');
  const welcome = page.locator('.welcome-screen').getByRole('form', { name: 'Create project session' });
  await welcome.getByRole('combobox', { name: 'Execution', exact: true }).selectOption('docker');
  await welcome.getByRole('combobox', { name: 'Repository', exact: true }).selectOption('');
  await expect(welcome.getByRole('button', { name: 'Write first message' })).toBeDisabled();
  await welcome.getByRole('combobox', { name: 'Repository', exact: true }).selectOption(checkouts[0].id);
  failures.create = true;
  let resumeCreation!: () => void;
  failures.wait = new Promise<void>((resolve) => { resumeCreation = resolve; });
  await welcome.getByRole('button', { name: 'Write first message' }).click();
  await startWithMessage(page, 'Review this checkout.');
  const setup = page.getByRole('dialog', { name: 'New session' });
  await expect(setup.getByRole('status')).toContainText('Starting session');
  resumeCreation();
  failures.wait = undefined;
  await expect(setup.getByRole('alert')).toHaveText('Repository is no longer available.');
  await setup.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(setup.getByRole('combobox', { name: 'Execution', exact: true })).toHaveValue('docker');
  await expect(setup.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  failures.create = false;
  await setup.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(setup).toBeHidden();
  await showSessionSettings(page);
  await expect(execution(page)).toHaveText('Docker');
  expect(creations[0]).toMatchObject({ provider: 'claude', execution: 'docker', checkoutId: checkouts[0].id, checkoutMode: 'current' });
});
