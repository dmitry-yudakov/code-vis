import { fetchArenaSnapshot, fulfillArenaSnapshot } from './arena-stream';
import { expect, test } from './arena-stream';
import { openMachineSettings } from './machine-settings';
import { showSessionSettings } from './workspace-navigation';
import type { AgentMessageRequest, ArenaMachineSnapshot, PublicSession, UserMessage } from '../src/shared/types';

const MACHINE_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const AGENT_ID = '44444444-4444-4444-8444-444444444444';
const BINDING_ID = '55555555-5555-4555-8555-555555555555';
const RUN_ID = '66666666-6666-4666-8666-666666666666';
const ASSISTANT_ID = '77777777-7777-4777-8777-777777777777';
const NOW = '2026-09-04T12:00:00.000Z';

// Polling can still be reading an intercepted Arena response when the last assertion finishes.
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'wait' }); });

for (const securityLevel of ['guarded', 'native'] as const) {
test(`opens a ${securityLevel} executor session, streams, and preserves its offline card`, async ({ page }) => {
  let online = true;
  let delayedHomeReadiness: Promise<void> | undefined;
  await page.route('**/api/health', async (route) => {
    await delayedHomeReadiness;
    await route.continue();
  });
  let remoteMessagePath = '';
  let remoteHistoryPath = '';
  let remoteStatusReads = 0;
  const project = {
    version: 1 as const, revision: 0, id: PROJECT_ID, name: 'Remote project',
    repositories: [{ id: BINDING_ID, hostId: MACHINE_ID, checkoutId: 'remote-checkout', role: 'primary' as const }],
    createdAt: NOW, updatedAt: NOW,
  };
  let remoteSession: PublicSession = {
    version: 3, revision: 0, id: SESSION_ID, title: 'Work on the laptop', projectId: PROJECT_ID,
    repositories: project.repositories, createdAt: NOW, updatedAt: NOW,
    participants: [
      { id: `${SESSION_ID}:human`, kind: 'human', displayName: 'You' },
      { id: AGENT_ID, kind: 'agent', displayName: 'Claude', provider: 'claude', role: 'coder', defaultMode: 'plan' },
    ],
    primaryAgentId: AGENT_ID, messages: [], pinnedDiagramIds: [], annotations: {}, sketches: [],
  };

  const machineSnapshot = (): ArenaMachineSnapshot => ({
    machine: {
      id: MACHINE_ID, label: 'Laptop executor', kind: 'remote', state: online ? 'online' : 'offline',
      lastSeenAt: NOW,
    },
    ...(securityLevel === 'native' ? { securityLevel: 'native' as const } : {}),
    projects: [project],
    checkouts: [{ id: 'remote-checkout', name: 'remote-repo', relativePath: 'remote-repo' }],
    recentCheckoutIds: ['remote-checkout'],
    providers: online ? {
      claude: { available: true, authenticated: true, supportedModes: securityLevel === 'native' ? ['ask', 'plan', 'agent', 'edits', 'auto', 'full'] : ['ask', 'plan', 'agent'] },
      codex: { available: false, authenticated: 'unknown', supportedModes: [] },
    } : {
      claude: { available: false, authenticated: 'unknown', supportedModes: [] },
      codex: { available: false, authenticated: 'unknown', supportedModes: [] },
    },
    sessions: [{
      id: SESSION_ID, revision: remoteSession.revision, title: remoteSession.title, projectId: PROJECT_ID,
      repositoryCheckoutIds: ['remote-checkout'],
      agents: [{ id: AGENT_ID, displayName: 'Claude', provider: 'claude', role: 'coder' }],
      updatedAt: remoteSession.updatedAt,
      ...(remoteSession.messages.at(-1) ? {
        lastActivity: {
          messageId: remoteSession.messages.at(-1)!.id,
          createdAt: remoteSession.messages.at(-1)!.createdAt,
          status: remoteSession.messages.at(-1)!.status,
        },
      } : {}),
    }],
    archivedSessions: [], runs: { active: [], recent: [] },
  });

  await page.route('**/api/arena', async (route) => {
    const local = await fetchArenaSnapshot(route);
    const body = await local.json() as { machines: ArenaMachineSnapshot[] };
    await fulfillArenaSnapshot(route, { response: local, json: { machines: [...body.machines, machineSnapshot()] } });
  });
  await page.route(`**/api/machines/${MACHINE_ID}/**`, async (route) => {
    const url = new URL(route.request().url());
    const prefix = `/api/machines/${MACHINE_ID}`;
    const pathname = url.pathname.slice(prefix.length);
    if (route.request().method() === 'GET' && pathname === '/sessions') {
      await route.fulfill({ json: { sessions: [remoteSession] } });
      return;
    }
    if (route.request().method() === 'GET' && pathname === `/sessions/${SESSION_ID}`) {
      await route.fulfill({ json: { session: remoteSession } });
      return;
    }
    if (route.request().method() === 'GET' && pathname === '/agent/runs') {
      await route.fulfill({ json: { active: [], recent: [] } });
      return;
    }
    if (route.request().method() === 'GET' && pathname === '/repository/status') {
      remoteStatusReads++;
      await route.fulfill({ json: { tree: { isRepository: true, branch: 'main', upstream: 'origin/main', pushTarget: 'origin/main', ahead: 1, files: [] } } });
      return;
    }
    if (route.request().method() === 'GET' && pathname === '/repository/history') {
      remoteHistoryPath = url.pathname;
      expect(url.searchParams.get('checkoutId')).toBe('remote-checkout');
      await route.fulfill({ json: { history: { isRepository: true, commits: [{
        hash: 'a'.repeat(40), subject: 'Committed on the laptop', author: 'Remote owner', date: NOW,
      }], truncated: false } } });
      return;
    }
    if (route.request().method() === 'GET' && pathname === '/repository/commit') {
      expect(url.searchParams.get('checkoutId')).toBe('remote-checkout');
      expect(url.searchParams.get('hash')).toBe('a'.repeat(40));
      expect(url.pathname).toBe(`/api/machines/${MACHINE_ID}/repository/commit`);
      await route.fulfill({ json: url.searchParams.has('path') ? { patch: '@@ -1 +1 @@\n-before\n+Remote committed content' } : { details: {
        hash: 'a'.repeat(40), author: 'Remote owner', email: 'remote@example.invalid', date: NOW,
        message: 'Committed on the laptop\n\nRemote full message', parents: [], files: [{ path: 'remote.txt', status: 'M' }],
      } } });
      return;
    }
    if (route.request().method() === 'POST' && pathname === '/agent/message') {
      remoteMessagePath = url.pathname;
      const input = route.request().postDataJSON() as AgentMessageRequest;
      const user: UserMessage = {
        id: input.messageId, role: 'user', authorId: `${SESSION_ID}:human`,
        addressedParticipantId: AGENT_ID, text: input.text, createdAt: NOW, status: 'sent',
        diagramAttachments: [], mode: input.mode,
        ...(securityLevel === 'native' && input.mode === 'agent' ? { level: 'native' as const } : {}),
      };
      const assistant = {
        id: ASSISTANT_ID, role: 'assistant' as const, authorId: AGENT_ID, createdAt: NOW,
        status: 'complete' as const, rawMarkdown: 'Remote answer arrived.',
        blocks: [{ kind: 'markdown' as const, markdown: 'Remote answer arrived.' }], mode: input.mode,
        ...(securityLevel === 'native' && input.mode === 'agent' ? { level: 'native' as const } : {}),
      };
      remoteSession = { ...remoteSession, revision: 1, updatedAt: NOW, messages: [user, assistant] };
      const events = [
        { type: 'run-started', runId: RUN_ID, sessionId: SESSION_ID, messageId: input.messageId, participantId: AGENT_ID },
        { type: 'status', runId: RUN_ID, phase: 'responding', label: 'Writing the remote answer' },
        { type: 'assistant-message', runId: RUN_ID, message: assistant },
        { type: 'done', runId: RUN_ID, durationMs: 10, cancelled: false },
      ];
      await route.fulfill({
        contentType: 'application/x-ndjson',
        body: `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
      });
      return;
    }
    await route.fulfill({ status: 404, json: { error: `Unhandled remote route ${pathname}` } });
  });

  await page.goto('/arena');
  const arena = page.getByRole('main', { name: 'Arena' });
  const remoteMachine = arena.getByRole('region', { name: 'Laptop executor' });
  await expect(remoteMachine).toContainText('Online');
  await expect(arena.getByRole('region', { name: 'Security level' })).toContainText('Guarded');
  // A home refresh may finish after navigation to a different executing machine.
  let releaseReadiness = () => {};
  delayedHomeReadiness = new Promise<void>((resolve) => { releaseReadiness = resolve; });
  const refreshedHome = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/health');
  const refreshRequest = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/health');
  await page.locator('.app-header').getByRole('button', { name: 'Refresh' }).click();
  await refreshRequest;
  await remoteMachine.getByRole('link', { name: 'Open Work on the laptop' }).click();
  await expect(page).toHaveURL(/\/\?(?:session|project)=/);
  await expect(page.locator('.project-search-trigger')).toContainText('Remote project');
  const conversation = page.getByRole('complementary', { name: 'Conversation' });
  await expect(conversation).toBeVisible();
  releaseReadiness(); await refreshedHome; delayedHomeReadiness = undefined;
  // Restart is a home-machine action even with an attached executor's conversation open.
  await page.route('**/api/codeai-lifecycle**', route => {
    expect(new URL(route.request().url()).pathname).toBe('/api/codeai-lifecycle');
    return route.fulfill({ json: { available: true, phase: 'idle', releaseId: 'home-release' } });
  });
  await conversation.getByRole('button', { name: 'Session actions' }).click();
  const headerBench = page.getByRole('menuitem', { name: 'Bench session' });
  await expect(headerBench).toBeDisabled();
  await expect(headerBench).toHaveAccessibleDescription('Update CodeAI on the execution machine to enable benching.');
  await page.keyboard.press('Escape');
  await page.locator('.more-menu > button').click();
  const bench = page.getByRole('button', { name: 'Bench session', exact: true });
  await expect(bench).toBeDisabled();
  await expect(bench).toHaveAccessibleDescription('Update CodeAI on the execution machine to enable benching.');
  await page.getByRole('button', { name: 'Build & restart CodeAI' }).click();
  const restart = page.getByRole('dialog', { name: 'Build and restart CodeAI?' });
  await expect(restart).toContainText('installed CodeAI checkout');
  await expect(restart).not.toContainText('remote-repo');
  await restart.getByRole('button', { name: 'Cancel', exact: true }).click();
  if (securityLevel === 'native') {
    await showSessionSettings(conversation);
    await expect(conversation.locator('.execution-line')).toContainText('Native');
    await conversation.locator('.mode-menu > button').click();
    await expect(page.getByRole('radio', { name: 'Accept edits', exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Full access', exact: true })).toBeVisible();
    await page.getByRole('radio', { name: 'Agent', exact: true }).click();
  }
  await expect.poll(() => remoteStatusReads).toBeGreaterThan(0);
  const statusBeforeTurn = remoteStatusReads;
  await conversation.locator('textarea').fill('Answer on the laptop');
  await conversation.getByRole('button', { name: 'Send' }).click();
  await expect(conversation.getByText('Remote answer arrived.')).toBeVisible();
  await expect.poll(() => remoteStatusReads).toBe(statusBeforeTurn + 1);
  if (securityLevel === 'native') {
    await expect(conversation.locator('.execution-line')).toContainText('Native');
    await expect(conversation.locator('.chat-message .mode-tag')).toHaveCount(0);
  }
  expect(remoteMessagePath).toBe(`/api/machines/${MACHINE_ID}/agent/message`);

  // An executor's Git credentials are not offered to its home machine.
  await page.getByRole('navigation', { name: 'Views', exact: true }).getByRole('button', { name: /^Repository/ }).click();
  await expect(page.locator('.git-branch-summary')).toContainText('↑1');
  await expect(page.locator('.git-branch-summary').getByRole('button')).toHaveCount(0);
  const repository = page.getByRole('complementary', { name: 'Repository', exact: true });
  await expect(repository.getByRole('textbox', { name: 'Commit message' })).toHaveCount(0);
  await repository.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(repository).toContainText('Committed on the laptop');
  expect(remoteHistoryPath).toBe(`/api/machines/${MACHINE_ID}/repository/history`);
  await repository.getByRole('button', { name: /Committed on the laptop/ }).click();
  await expect(repository).toContainText('Remote full message');
  await repository.getByRole('button', { name: 'M remote.txt', exact: true }).click();
  await expect(repository.getByLabel('Unified diff')).toContainText('+Remote committed content');

  // Home settings remain reachable here without admitting Docker on this executor.
  const ready = { available: true, authenticated: 'unknown', supportedModes: ['ask', 'plan', 'agent'] };
  await page.route('**/api/execution/docker', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ enabled: true });
    await route.fulfill({ json: { enabled: true, providers: { claude: ready, codex: ready } } });
  });
  await page.route('**/api/execution/docker/versions*', (route) => route.fulfill({ status: 503, json: { error: 'Offline fixture' } }));
  const settings = await openMachineSettings(page);
  await expect(settings.getByRole('region', { name: 'Security level' })).toContainText('Guarded');
  await settings.getByRole('checkbox', { name: 'Enable Docker' }).click();
  await expect(settings.getByRole('checkbox', { name: 'Enable Docker' })).toBeChecked();
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await showSessionSettings(conversation);
  await conversation.getByLabel(/^Execution: /).click();
  const continuation = page.getByRole('menuitem', { name: 'Continue in Docker…', exact: true });
  await expect(continuation).toBeDisabled();
  await expect(continuation).toHaveAccessibleDescription('Docker is disabled on this execution machine.');
  await conversation.getByLabel(/^Execution: /).press('Escape');

  // Refreshing home readiness must not replace the open executor's level or capabilities.
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  await page.locator('.app-header').getByRole('button', { name: 'Refresh' }).click();
  await page.goBack();
  await showSessionSettings(conversation);
  if (securityLevel === 'native') {
    await expect(conversation.locator('.execution-line')).toContainText('Native');
    await conversation.locator('.mode-menu > button').click();
    await expect(page.getByRole('radio', { name: 'Full access', exact: true })).toBeVisible();
    await conversation.locator('.mode-menu > button').click();
  } else await expect(conversation.locator('.execution-line')).not.toContainText('Native');

  online = false;
  await page.getByRole('link', { name: 'Arena', exact: true }).click();
  await page.locator('.app-header').getByRole('button', { name: 'Refresh' }).click();
  await expect(remoteMachine).toContainText('Offline');
  await expect(remoteMachine.getByRole('button', { name: 'Open Work on the laptop' })).toBeDisabled();
});

}
