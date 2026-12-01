import { describe, expect, it, vi } from 'vitest';
import { LaunchFailure, launchSession, type LaunchAttempt } from '@/features/session-launch/sessionLaunch';
import type { PublicSession } from '@/shared/types';
const session: PublicSession = { version: 12, revision: 0, id: crypto.randomUUID(), title: 'New session', primaryAgentId: crypto.randomUUID(),
  repositories: [{ id: crypto.randomUUID(), hostId: 'home', checkoutId: 'repo', role: 'primary' }],
  participants: [], messages: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), annotations: {}, sketches: [], pinnedDiagramIds: [] };
function attempt(): LaunchAttempt { return { settings: { machineId: 'remote', execution: 'local', provider: 'claude', mode: 'plan',
  checkoutMode: 'current', checkoutId: 'repo', modelSelection: { model: 'opus', effort: 'high' } },
  content: { text: 'Fix it', images: [], files: [{ name: 'report.txt', text: 'The error' }], reportIds: [] },
  creationRequestId: crypto.randomUUID(), messageId: crypto.randomUUID() }; }
const accepted = () => new Response('run data', { headers: { 'X-CodeAI-Run-Id': 'accepted-run' } });
const snapshot = (messageId?: string) => Response.json({ session: { ...session, messages: messageId ? [{ id: messageId, role: 'user' }] : [] } });

describe('captured background session launch', () => {
  it('targets an existing project worktree and withholds the first message if the executor returns the source', async () => {
    const setup = attempt();
    const projectId = crypto.randomUUID();
    const worktree = { id: crypto.randomUUID(), originCheckoutId: 'source', baseCommit: 'b'.repeat(40), branch: 'topic' };
    Object.assign(setup.settings, { projectId, existingWorktreeId: worktree.id });
    const outdated = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session: { ...session, projectId } }));
    await expect(launchSession(setup, 'home', outdated)).rejects.toThrow('different checkout');
    expect(outdated).toHaveBeenCalledTimes(1);
    await expect(launchSession(setup, 'home', outdated)).rejects.toThrow('different checkout');
    expect(outdated).toHaveBeenCalledTimes(1);
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session: { ...session, projectId, worktree } })).mockResolvedValueOnce(accepted());
    expect((await launchSession({ ...setup, session: undefined }, 'home', request)).started).toBe(true);
    const creation = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(creation).toMatchObject({ projectId, existingWorktreeId: worktree.id, checkoutMode: 'current' });
    expect(creation).not.toHaveProperty('checkoutId');
  });
  it.each([false, true])('sends the chosen role when creating a session (CodeAI: %s)', async codeai => {
    const setup = attempt(); setup.settings.role = 'tester';
    if (codeai) setup.settings.codeai = { projectId: crypto.randomUUID(), checkoutId: 'installation', bindingsFingerprint: 'a'.repeat(64) };
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session })).mockResolvedValueOnce(accepted());
    await launchSession(setup, 'home', request);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ role: 'tester' });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty('role');
  });
  it.each([false, true])('sends only explicitly checked archive permission at creation (checked: %s)', async checked => {
    const setup = attempt(); setup.settings.allowAgentArchive = checked;
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session })).mockResolvedValueOnce(accepted());
    await launchSession(setup, 'home', request);
    const creation = JSON.parse(String(request.mock.calls[0][1]?.body));
    if (checked) expect(creation.allowAgentArchive).toBe(true);
    else expect(creation).not.toHaveProperty('allowAgentArchive');
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty('allowAgentArchive');
  });
  it.each(['edits', 'full'] as const)('keeps an existing session’s %s mode during background delivery', async mode => {
    const setup = attempt();
    setup.session = session; setup.settings.mode = mode;
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(accepted());
    await launchSession(setup, 'home', request);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe('/api/machines/remote/agent/message');
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ sessionId: session.id, mode });
  });
  it('keeps the remembered isolation choice while sending only supported Local Codex instructions', async () => {
    const setup = attempt(); setup.settings.provider = 'codex'; setup.settings.instructions = 'isolated';
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session })).mockResolvedValueOnce(accepted());
    await launchSession(setup, 'home', request);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty('instructions');
    expect(setup.settings.instructions).toBe('isolated');
  });
  it.each([false, true])('rejects whitespace before creating a session, including with attachments (queue: %s)', async queue => {
    const setup = attempt(); setup.settings.waitForCheckout = queue;
    setup.content = { text: '  \n', files: [{ name: 'notes.txt', text: 'notes' }], images: [{ dataUrl: 'image' }], reportIds: ['report'] };
    const request = vi.fn<typeof fetch>();
    await expect(launchSession(setup, 'home', request)).rejects.toMatchObject({ editable: true, message: 'Enter a first message.' });
    expect(request).not.toHaveBeenCalled();
  });
  it('requires new text for a continuation, then sends it with the requested context to the inherited repositories', async () => {
    const setup = attempt();
    setup.settings.source = { id: crypto.randomUUID(), repositories: session.repositories, context: 'Earlier discussion' };
    setup.content.text = '';
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session })).mockResolvedValueOnce(accepted());
    await expect(launchSession(setup, 'home', request)).rejects.toThrow('Enter a first message.');
    expect(request).not.toHaveBeenCalled();
    setup.content.text = 'Review the next change.';
    await launchSession(setup, 'home', request);
    const creation = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(creation).toMatchObject({ creationRequestId: setup.creationRequestId, sourceSessionId: setup.settings.source.id });
    expect(creation).not.toHaveProperty('checkoutId');
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).text).toBe('Review the next change.\n\nEarlier discussion');
  });
  it('freezes target/choices and detaches its accepted stream without consuming provider output', async () => {
    const setup = attempt();
    const cancel = vi.fn();
    const stream = new ReadableStream({ cancel });
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session }))
      .mockResolvedValueOnce(new Response(stream, { headers: { 'X-CodeAI-Run-Id': 'queued-run' } }));
    const result = await launchSession(setup, 'home', request);
    expect(result).toMatchObject({ started: true, runId: 'queued-run' }); expect(cancel).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[1];
    expect(url).toBe('/api/machines/remote/agent/message');
    expect(JSON.parse(String(init?.body))).toMatchObject({ sessionId: session.id, participantId: session.primaryAgentId,
      messageId: setup.messageId, mode: 'plan', model: 'opus', effort: 'high', fileAttachments: setup.content.files });
  });
  it('replays a lost creation response under the same creation id', async () => {
    const setup = attempt(); const request = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(Response.json({ session })).mockResolvedValueOnce(accepted());
    await expect(launchSession(setup, 'home', request)).rejects.toMatchObject({ editable: false, uncertain: true });
    await launchSession(setup, 'home', request);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).creationRequestId).toBe(setup.creationRequestId);
    expect(request.mock.calls[1][1]?.body).toBe(request.mock.calls[0][1]?.body);
  });
  it('reconciles lost/duplicate acceptance with the canonical message and never sends a new UUID', async () => {
    const setup = attempt(); const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session }))
      .mockRejectedValueOnce(new Error('lost message response')).mockResolvedValueOnce(snapshot(setup.messageId));
    expect(await launchSession(setup, 'home', request)).toMatchObject({ started: true });
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
    const duplicate = attempt(); duplicate.session = session;
    const duplicateRequest = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ error: 'already accepted' }, { status: 409 }))
      .mockResolvedValueOnce(snapshot(duplicate.messageId));
    expect(await launchSession(duplicate, 'home', duplicateRequest)).toMatchObject({ started: true });
  });
  it('keeps a retained creation frozen, but permits editing a definitely rejected first message in its created session', async () => {
    const setup = attempt();
    await expect(launchSession(setup, 'home', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: 'Retained', creationState: 'retained' }, { status: 409 }))))
      .rejects.toMatchObject({ editable: false });
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session }))
      .mockResolvedValueOnce(Response.json({ error: 'Queue full' }, { status: 429 })).mockResolvedValueOnce(snapshot());
    await expect(launchSession(setup, 'home', request)).rejects.toEqual(new LaunchFailure('Queue full', true));
    expect(setup.session?.id).toBe(session.id);
  });
  it('uses the personal-device installation endpoint and fixed Local target; archived replay does not start a turn', async () => {
    const setup = attempt(); setup.settings.machineId = 'home';
    setup.settings.codeai = { projectId: crypto.randomUUID(), checkoutId: 'installation', bindingsFingerprint: 'a'.repeat(64) };
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session: { ...session, archivedAt: new Date().toISOString() } }));
    await expect(launchSession(setup, 'home', request)).rejects.toMatchObject({ editable: true });
    expect(request.mock.calls[0][0]).toBe('/api/codeai-session');
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ action: 'create', preparedContext: setup.settings.codeai });
    expect(request).toHaveBeenCalledTimes(1);
  });

});


describe('compatibility and in-flight acceptance', () => {
  it('requires content before creating a queued session and omits scheduling fields for ordinary starts', async () => {
    const setup = attempt(); setup.settings.waitForCheckout = true;
    setup.content = { text: '  ', images: [], files: [], reportIds: [] };
    const request = vi.fn<typeof fetch>();
    await expect(launchSession(setup, 'home', request)).rejects.toMatchObject({ editable: true, message: 'Enter a first message.' });
    expect(request).not.toHaveBeenCalled();
    const ordinary = attempt();
    request.mockResolvedValueOnce(Response.json({ session })).mockResolvedValueOnce(accepted());
    await launchSession(ordinary, 'home', request);
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty('waitForCheckout');
  });

  it('submits queued starts to the same executor and reports acceptance without waiting for execution', async () => {
    const setup = attempt(); setup.settings.waitForCheckout = true;
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session }))
      .mockResolvedValueOnce(new Response(new ReadableStream(), { headers: { 'X-CodeAI-Run-Id': 'waiting', 'X-CodeAI-Run-State': 'queued' } }));
    expect(await launchSession(setup, 'home', request)).toMatchObject({ started: true, queued: true, runId: 'waiting' });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty('waitForCheckout');
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({ waitForCheckout: true, mode: setup.settings.mode });
  });

  it('allows clearing a definitive older-executor schema rejection without silently dropping the creation UUID', async () => {
    const setup = attempt();
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: 'Choose valid session settings. Worktree creation requires one source repository and a creation request UUID.',
    }, { status: 400 }));
    await expect(launchSession(setup, 'home', request)).rejects.toMatchObject({ editable: true, uncertain: false, message: expect.stringContaining('Update CodeAI') });
    expect(request).toHaveBeenCalledOnce();
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).creationRequestId).toBe(setup.creationRequestId);
    expect(setup.session).toBeUndefined();
  });

  it('preserves executor blocker details alongside the durable creation state', async () => {
    const setup = attempt(); setup.settings.checkoutMode = 'worktree';
    const worktreeConflict = { machineId: 'remote', kind: 'turn', blockingTurns: [{ sessionId: session.id, state: 'needs-you' }] };
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: 'Executor busy', worktreeConflict, creationState: 'none' }, { status: 409 }));
    await expect(launchSession(setup, 'home', request)).rejects.toMatchObject({ editable: true, uncertain: false, worktreeConflict });
  });

  it('omits new evidence fields on plain messages and never waits for an older executor stream', async () => {
    const setup = attempt(); setup.content.files = [];
    const cancelled = vi.fn();
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ session }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel: cancelled }), { headers: { 'Content-Type': 'application/x-ndjson' } }))
      .mockResolvedValueOnce(snapshot(setup.messageId));
    expect(await launchSession(setup, 'home', request)).toMatchObject({ started: true });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty('fileAttachments');
    expect(cancelled).toHaveBeenCalledOnce();
  });
  it('keeps the same frozen message when a retry conflicts with a reservation before its durable append', async () => {
    const setup = attempt(); setup.session = session; setup.messageAttempted = true;
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(Response.json({ error: 'busy', activeRun: { runId: 'accepting' } }, { status: 409 }))
      .mockResolvedValueOnce(snapshot());
    await expect(launchSession(setup, 'home', request)).rejects.toMatchObject({ editable: false, uncertain: true });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).messageId).toBe(setup.messageId);
  });
});
