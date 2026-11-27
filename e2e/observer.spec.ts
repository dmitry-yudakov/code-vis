import { test, expect, fulfillArenaSnapshot, type APIRequestContext, type Page } from './arena-stream';
import type { ArenaSnapshot, CheckoutsResponse, DurableProject, PublicSession } from '../src/shared/types';
import type { ObserverNewSessionAction } from '../src/shared/observer';

async function fixture(request: APIRequestContext) {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const { project } = await (await request.post('/api/projects', { data: { name: `Observer ${Date.now()}`, checkoutIds: [checkouts.find(c => c.relativePath === 'alpha')!.id] } })).json();
  const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json() as { session: PublicSession };
  return session;
}
async function open(page: Page) {
  await page.getByRole('button', { name: /^More$/, exact: true }).click();
  await page.getByRole('button', { name: 'Observer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Observer', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function voiceMocks(page: Page, sessionId: string, commands?: string[],
  live?: { machineId: string; whisper?: boolean; stall?: boolean; correction?: string; newSession?: ObserverNewSessionAction;
    proposalText?: string; screenOnly?: true }, manualCapture = false) {
  await page.addInitScript(({ sessionId, commands, live, manualCapture }) => {
    const makeTrack = (enabled: boolean) => Object.assign(new EventTarget(), { enabled, onended: null, stop() { this.enabled = false; } });
    const track = makeTrack(true);
    let confirmationTrack: typeof track | undefined;
    const stats = { starts: 0, spoken: [] as string[], transcriptions: 0, sendingLiveAudio: false, closed: false,
      get microphoneEnabled() { return track.enabled; },
      get confirmationEnabled() { return confirmationTrack?.enabled ?? false; } };
    (window as unknown as { observerVoiceStats: typeof stats }).observerVoiceStats = stats;
    class AudioNode {
      onprocessorerror = null;
      port = { onmessage: null as ((event: { data: unknown }) => void) | null, close() {},
        postMessage: () => queueMicrotask(() => this.port.onmessage?.({ data: 'stopped' })) };
      connect() { return this; }
      disconnect() {}
      play() {
        const emit = (chunks = 18) => {
          for (let i = 0; i < chunks; i++) {
            const data = new Float32Array(2048); if (i < 3) data.fill(0.15);
            this.port.onmessage?.({ data });
          }
        };
        if (manualCapture) Object.assign(window, { emitObserverAudio: emit });
        else setTimeout(emit, 10);
      }
    }
    class AudioInput {
      sampleRate = 16000; state = 'running'; destination = {}; onstatechange = null;
      audioWorklet = { async addModule() {} }; async resume() {} async close() {}
      createMediaStreamSource() { return { connect(node: AudioNode) { node.play(); return node; }, disconnect() {} }; }
    }
    class Utterance { voice = undefined; onend?: () => void; onerror = null; constructor(public text: string) {} }
    Object.defineProperty(window, 'AudioContext', { value: AudioInput });
    Object.defineProperty(window, 'AudioWorkletNode', { value: AudioNode });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      stats.starts++;
      return { getTracks: () => [track], getAudioTracks: () => [track], clone: () => {
        const clone = confirmationTrack = makeTrack(track.enabled);
        return { getTracks: () => [clone] };
      } };
    } });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance });
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ name: 'Test voice', lang: 'en', localService: true }], cancel() {},
      speak(utterance: Utterance) {
        if ((live ? stats.confirmationEnabled : track.enabled) || stats.sendingLiveAudio) throw new Error('Playback reached an enabled microphone');
        stats.spoken.push(utterance.text); setTimeout(() => utterance.onend?.(), 10);
      },
    } });
    const utterances = commands ?? ['What needs me?', `Tell session ${sessionId} to continue`, 'Send it', 'Stop listening'];
    if (live) {
      class Peer {
        channel = { onopen: () => {} };
        addTrack() {
          stats.sendingLiveAudio = true;
          return { replaceTrack: async (track: unknown) => { stats.sendingLiveAudio = Boolean(track); } };
        }
        createDataChannel() { return this.channel; }
        async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
        async setLocalDescription() {}
        async setRemoteDescription() { if (!live?.stall) this.channel.onopen(); }
        close() { stats.sendingLiveAudio = false; stats.closed = true; }
      }
      Object.defineProperty(window, 'RTCPeerConnection', { value: Peer });
    }
    const original = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (url === '/api/observer/live' && live) {
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({
          start(controller) {
            const send = (event: object) => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
            send({ type: 'ready', sdp: 'v=0\r\n' });
            if (!live.stall) send({ type: 'preview', preview: live.newSession ? { action: live.newSession }
              : { proposal: { machineId: live.machineId, sessionId, text: live.proposalText ?? 'Continue from the saved checkpoint.' },
                screenOnly: live.screenOnly } });
            const correction = setTimeout(() => {
              if (live.correction) send({ type: 'preview', preview: { proposal: { machineId: live.machineId, sessionId, text: live.correction } } });
            }, 100);
            const utterance = setTimeout(() => send({ type: 'message', role: 'user', text: 'Send it' }), 200);
            const heartbeat = setInterval(() => send({ type: 'heartbeat' }), 5000);
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(correction); clearTimeout(utterance); clearInterval(heartbeat); controller.close();
            }, { once: true });
          },
        }));
      }
      if (url === '/api/voice') {
        if (init?.method === 'POST') {
          if ((live ? stats.confirmationEnabled : track.enabled) || stats.sendingLiveAudio) throw new Error('Transcription reached an enabled microphone');
          stats.transcriptions++;
          return Response.json({ text: utterances.shift() ?? 'Stop listening' });
        }
        return Response.json({ configured: live?.whisper ?? true, language: 'en' });
      }
      return original(url, init);
    };
  }, { sessionId, commands, live, manualCapture });
}

async function launchProject(request: APIRequestContext): Promise<DurableProject> {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const response = await request.post('/api/projects', { data: { name: `Observer Launch ${Date.now()}`,
    checkoutIds: [checkouts.find(item => item.relativePath === 'beta')!.id] } });
  expect(response.ok()).toBe(true);
  return (await response.json()).project;
}

for (const mode of ['text', 'Voice', 'Live voice'] as const) {
  test(`Observer prepares new-session setup from ${mode} and only launches on confirmation`, async ({ page, request }, testInfo) => {
    const project = await launchProject(request);
    const { machines } = await (await request.get('/api/arena')).json() as ArenaSnapshot;
    const machineId = machines.find(entry => entry.machine.kind === 'local')!.machine.id;
    const launch = mode === 'text' ? 'start' : 'queue';
    const text = 'Run the focused tests.';
    const question = `${launch} a new session in ${project.name} to ${text}`;
    if (mode === 'Voice') await voiceMocks(page, '', [question]);
    if (mode === 'Live voice') await voiceMocks(page, '', [], { machineId,
      newSession: { kind: 'new-session', machineId, projectId: project.id, launch, text } });
    await page.setViewportSize({ width: mode === 'text' ? 1280 : 390, height: 844 });
    await page.goto('/arena');
    const observer = await open(page);
    if (mode === 'text') {
      await observer.getByRole('textbox', { name: 'Ask Observer' }).fill(question);
      await observer.getByRole('button', { name: 'Ask', exact: true }).click();
    } else await observer.getByRole('button', { name: mode, exact: true }).click();
    const setup = page.getByRole('dialog', { name: 'New session', exact: true });
    const first = setup.getByRole('textbox', { name: 'First message (optional)' });
    await expect(first).toHaveValue(text);
    await expect(setup.getByLabel('Project', { exact: true })).toHaveValue(project.id);
    await expect(observer).toBeHidden();
    expect((await (await request.get(`/api/sessions?projectId=${project.id}`)).json()).sessions).toHaveLength(0);
    if (mode === 'Live voice') await expect.poll(() => page.evaluate(() => (window as any).observerVoiceStats.closed)).toBe(true);
    if (mode === 'Voice') {
      await setup.locator('input[type=file]').setInputFiles({ name: 'invalid.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([255]) });
      await expect(setup.getByRole('alert')).toContainText('Attach a UTF-8 text file or an image.');
      await expect(setup.getByRole('button', { name: 'Queue session', exact: true })).toBeEnabled();
    }
    await setup.screenshot({ path: testInfo.outputPath('observer-new-session.png'), animations: 'disabled' });
    const sent = page.waitForRequest(req => req.url().endsWith('/api/agent/message') && req.method() === 'POST');
    if (launch === 'queue') await first.press('Enter');
    else await setup.getByRole('button', { name: 'Start in background', exact: true }).click();
    const message = (await sent).postDataJSON();
    expect(message.text).toBe(text);
    expect(Boolean(message.waitForCheckout)).toBe(launch === 'queue');
    await expect.poll(async () => {
      const response = await request.get(`/api/sessions/${message.sessionId}`);
      return (await response.json()).session?.messages[0]?.text;
    }).toBe(text);
  });
}

test('Observer preserves an edited setup draft when another new session is requested', async ({ page, request }) => {
  const project = await launchProject(request);
  await page.goto('/arena');
  const newSession = page.getByRole('button', { name: `New session in ${project.name}`, exact: true });
  await newSession.click();
  const setup = page.getByRole('dialog', { name: 'New session', exact: true });
  const first = setup.getByRole('textbox', { name: 'First message (optional)' });
  await first.fill('Keep the existing setup draft.');
  await setup.getByRole('button', { name: 'Close setup', exact: true }).click();
  const observer = await open(page);
  const ask = observer.getByRole('textbox', { name: 'Ask Observer' });
  const requestText = `queue a new session in ${project.name} to Try the new task.`;
  await ask.fill(requestText);
  await observer.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(observer.getByRole('alert')).toContainText('Review the pending draft');
  await expect(ask).toHaveValue(requestText);
  await expect(setup).toBeHidden();
  await observer.getByRole('button', { name: 'Close', exact: true }).click();
  await newSession.click();
  await expect(first).toHaveValue('Keep the existing setup draft.');
});

for (const phone of [false, true]) {
  test(`observer Live voice confirms locally and cleans up on ${phone ? 'phone' : 'desktop'}`, async ({ page, request }, testInfo) => {
    const session = await fixture(request);
    const arena = await (await request.get('/api/arena')).json() as ArenaSnapshot;
    const machine = arena.machines.find(entry => entry.machine.kind === 'local')!;
    await page.setViewportSize({ width: phone ? 390 : 1280, height: phone ? 844 : 900 });
    await voiceMocks(page, session.id, ['Send it'], { machineId: machine.machine.id });
    await page.goto(`/?session=${session.id}`);
    const dialog = await open(page);
    await dialog.getByRole('button', { name: 'Live voice', exact: true }).click();
    await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
    const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
    expect(saved.messages.filter(message => message.role === 'user' && message.text === 'Continue from the saved checkpoint.')).toHaveLength(1);
    const spoken = await page.evaluate(() => (window as any).observerVoiceStats.spoken as string[]);
    expect(spoken[0]).toContain('Continue from the saved checkpoint.');
    await dialog.screenshot({ path: testInfo.outputPath('observer-live.png') });
    await dialog.getByRole('button', { name: 'Stop voice', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).observerVoiceStats.closed)).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Live voice', exact: true })).toBeVisible();
  });
}

test('observer Live transcript cannot confirm a follow-up when local Whisper is unavailable', async ({ page, request }) => {
  const session = await fixture(request);
  const arena = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machine = arena.machines.find(entry => entry.machine.kind === 'local')!;
  await voiceMocks(page, session.id, [], { machineId: machine.machine.id, whisper: false });
  await page.goto(`/?session=${session.id}`);
  const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Live voice', exact: true }).click();
  await expect(dialog.getByText('Review the message on screen.')).toBeVisible();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Send it');
  const before = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
  expect(before.messages).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
});

test('Observer Live mute stops both microphones during a spoken confirmation and keeps the call', async ({ page, request }, testInfo) => {
  const session = await fixture(request);
  const { machines } = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machineId = machines.find(entry => entry.machine.kind === 'local')!.machine.id;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('code-ai:theme', 'dark'));
  await voiceMocks(page, session.id, ['Send it'], { machineId }, true);
  const stats = () => page.evaluate(() => (window as any).observerVoiceStats);
  await page.goto(`/?session=${session.id}`);
  const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Live voice', exact: true }).click();
  await expect.poll(stats).toMatchObject({ confirmationEnabled: true, sendingLiveAudio: false });
  await page.evaluate(() => (window as any).emitObserverAudio(3));
  await dialog.getByRole('button', { name: 'Mute microphone', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Microphone muted');
  await expect.poll(stats).toMatchObject({ microphoneEnabled: false, confirmationEnabled: false, sendingLiveAudio: true,
    transcriptions: 0, closed: false });
  await dialog.screenshot({ path: testInfo.outputPath('observer-live-muted.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Unmute microphone', exact: true }).click();
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: true, confirmationEnabled: false,
    sendingLiveAudio: true, transcriptions: 0, closed: false });
  await expect(dialog.getByRole('status')).toContainText('Review the message on screen.');
  await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
  const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
  expect(saved.messages.filter(message => message.role === 'user').map(message => message.text)).toEqual(['Continue from the saved checkpoint.']);
});

for (const { mode, text, screenOnly } of [
  { mode: 'Voice', text: 'Продължи с промените в README.' },
  { mode: 'Live voice', text: 'Продължи с промените в README.' },
  { mode: 'Live voice', text: 'Keep the README changes.', screenOnly: true },
] as const) {
  test(`observer ${mode} keeps ${screenOnly ? 'an English draft requested in Bulgarian' : 'a Bulgarian draft'} on screen`, async ({ page, request }) => {
    const session = await fixture(request);
    const arena = await (await request.get('/api/arena')).json() as ArenaSnapshot;
    const machineId = arena.machines.find(entry => entry.machine.kind === 'local')!.machine.id;
    const question = `Изпрати съобщение до сесията: ${text}`;
    if (mode === 'Live voice') await voiceMocks(page, session.id, ['Send it'], { machineId, proposalText: text, screenOnly });
    else {
      await voiceMocks(page, session.id, [question, 'Send it']);
      await page.route('**/api/observer', route => route.fulfill({ json: {
        answer: 'Съобщението е готово за преглед.', mentions: [], total: 1, included: 1, observedAt: new Date().toISOString(),
        proposal: { machineId, sessionId: session.id, text },
      } }));
    }
    await page.goto(`/?session=${session.id}`);
    const dialog = await open(page);
    await dialog.getByRole('button', { name: mode, exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Review the message on screen.' })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Message to session' })).toHaveValue(text);
    expect(await page.evaluate(() => (window as any).observerVoiceStats)).toMatchObject({
      spoken: [], transcriptions: mode === 'Live voice' ? 0 : 1, sendingLiveAudio: mode === 'Live voice',
    });
    if (mode === 'Live voice') await dialog.getByRole('button', { name: 'Stop voice', exact: true }).click();
    if (screenOnly) {
      await page.reload();
      await open(page);
    }
    await expect(dialog.getByRole('textbox', { name: 'Message to session' })).toBeEditable();
    await dialog.getByRole('button', { name: 'Voice', exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Review the message on screen.' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Voice', exact: true })).toBeEnabled();
    expect(await page.evaluate(() => (window as any).observerVoiceStats)).toMatchObject({
      spoken: [], transcriptions: mode === 'Live voice' ? 1 : 2, sendingLiveAudio: false,
    });
    const readSession = async () => (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
    expect((await readSession()).messages).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
    await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
    expect((await readSession()).messages.filter(message => message.role === 'user').map(message => message.text)).toEqual([text]);
  });
}

test('observer Live times out a stalled media connection despite server heartbeats', async ({ page, request }) => {
  const session = await fixture(request);
  const arena = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machine = arena.machines.find(entry => entry.machine.kind === 'local')!;
  await voiceMocks(page, session.id, [], { machineId: machine.machine.id, stall: true });
  await page.goto(`/?session=${session.id}`);
  const dialog = await open(page);
  await page.clock.install();
  await dialog.getByRole('button', { name: 'Live voice', exact: true }).click();
  await expect(dialog.getByText('Connecting to Codex Live…')).toBeVisible();
  await page.clock.runFor(27_000);
  await expect(dialog.getByText('Could not establish Live audio. Check the network and retry.')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).observerVoiceStats.closed)).toBe(true);
});

test('observer Live reads back only the newer preview when the user corrects a slow request', async ({ page, request }) => {
  const session = await fixture(request);
  const arena = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machine = arena.machines.find(entry => entry.machine.kind === 'local')!;
  const correction = 'Run the focused tests first.';
  await voiceMocks(page, session.id, ['Send it'], { machineId: machine.machine.id, correction });
  await page.goto(`/?session=${session.id}`);
  const dialog = await open(page);
  let reads = 0;
  await page.route(`**/api/sessions/${session.id}`, async route => {
    if (route.request().method() === 'GET' && reads++ === 0) await new Promise(resolve => setTimeout(resolve, 400));
    await route.continue().catch(() => undefined);
  });
  await dialog.getByRole('button', { name: 'Live voice', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
  const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
  expect(saved.messages.filter(message => message.role === 'user').map(message => message.text)).toEqual([correction]);
});

for (const theme of ['light', 'dark']) for (const phone of [false, true]) {
  test(`observer briefing and canonical follow-up keep ordinary drafts: ${theme} ${phone ? 'phone' : 'desktop'}`, async ({ page, request }, testInfo) => {
    const session = await fixture(request);
    await page.setViewportSize({ width: phone ? 390 : 1280, height: phone ? 844 : 900 });
    await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), theme);
    await page.goto(`/?session=${session.id}`);
    const composer = page.getByRole('complementary', { name: 'Conversation', exact: true }).getByRole('textbox', { name: 'Instruction', exact: true });
    await composer.fill('Keep my ordinary draft');
    const dialog = await open(page);
    await dialog.getByRole('button', { name: 'Briefing', exact: true }).click();
    await expect(dialog.getByLabel('Observer conversation')).toContainText('active sessions.');
    await dialog.getByRole('textbox', { name: 'Ask Observer', exact: true }).fill(`Tell session ${session.id} to use the existing library and continue`);
    await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Send follow-up', exact: true })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Message to session' })).toHaveValue('Use the existing library and continue.');
    await dialog.screenshot({ path: testInfo.outputPath(`observer-${theme}-${phone ? 'phone' : 'desktop'}.png`) });
    await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
    await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
    const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
    expect(saved.messages.filter(m => m.role === 'user' && m.text === 'Use the existing library and continue.')).toHaveLength(1);
    await dialog.getByRole('textbox', { name: 'Ask Observer' }).fill(`What did session ${session.id} finish?`);
    await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(dialog.getByLabel('Observer conversation')).toContainText('Recent saved text includes the existing library follow-up.');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(composer).toHaveValue('Keep my ordinary draft');
    await open(page);
    await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
  });
}

test('observer errors preserve text and reload keeps a frozen exact-delivery preview', async ({ page, request }) => {
  const session = await fixture(request);
  await page.goto('/arena'); const dialog = await open(page);
  const input = dialog.getByRole('textbox', { name: 'Ask Observer' });
  await input.fill('[observer-invalid]'); await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('invalid answer'); await expect(input).toHaveValue('[observer-invalid]');
  await input.fill(`Tell session ${session.id} to continue`); await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Send follow-up' })).toBeVisible();
  let messageId: string | undefined;
  await page.route('**/api/agent/message', route => { messageId = route.request().postDataJSON().messageId; return route.abort(); });
  await page.route(`**/api/sessions/${session.id}`, route => {
    if (messageId) return route.fulfill({ status: 503, json: { error: 'Disconnected' } });
    return route.continue();
  });
  await dialog.getByRole('button', { name: 'Send follow-up' }).click();
  await expect(dialog.getByRole('button', { name: 'Check delivery' })).toBeVisible();
  await page.reload(); await open(page);
  await expect(dialog).toContainText('Use the existing library and continue.');
  await expect(dialog.getByRole('button', { name: 'Check delivery' })).toBeVisible();
  await page.unroute(`**/api/sessions/${session.id}`);
  await dialog.getByRole('button', { name: 'Check delivery' }).click();
  await expect(dialog.getByRole('button', { name: 'Check delivery' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Cancel message' })).toHaveCount(0);
  await expect(input).toBeEditable();
  await dialog.getByRole('button', { name: 'Briefing', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('active sessions.');
  await expect(dialog.getByRole('button', { name: 'Check delivery' })).toBeVisible();
  await page.unroute('**/api/agent/message');
  await dialog.getByRole('button', { name: 'Retry send', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
  expect(messageId).toBeTruthy();
});

test('Observer shows both provider logos and switches provider by keyboard', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('code-ai:device:v1:preferences', JSON.stringify({ version: 1, provider: 'claude' })));
  await page.goto('/arena');
  const dialog = await open(page);
  const provider = dialog.getByRole('combobox', { name: /^Provider/ });
  await expect(provider.locator('[data-provider-logo="claude"]')).toBeVisible();
  await provider.press('ArrowDown');
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option', { name: 'Claude', exact: true }).locator('[data-provider-logo="claude"]')).toBeVisible();
  const codex = list.getByRole('option', { name: 'Codex', exact: true });
  await expect(codex.locator('[data-provider-logo="codex"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('observer-provider-menu.png'), animations: 'disabled' });
  await page.keyboard.press('ArrowDown');
  await expect(codex).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(provider.locator('[data-provider-logo="codex"]')).toBeVisible();
  await expect(dialog).toContainText('Text and Voice share session excerpts with Codex.');
});

test('Observer revises an unsent message conversationally and preserves direct edits on failure', async ({ page, request }) => {
  const session = await fixture(request);
  await page.goto('/arena'); const dialog = await open(page);
  const input = dialog.getByRole('textbox', { name: 'Ask Observer' });
  await input.fill(`Tell session ${session.id} to continue`); await input.press('Enter');
  const message = dialog.getByRole('textbox', { name: 'Message to session' });
  await expect(message).toHaveValue('Use the existing library and continue.');
  await input.fill('Change that message to run focused tests first'); await input.press('Enter');
  await expect(message).toHaveValue('Run focused tests before continuing.');
  await message.fill('Run the Observer tests, then continue.');
  await input.fill('[observer-invalid]'); await input.press('Enter');
  await expect(dialog.getByRole('alert').last()).toContainText('invalid answer');
  await expect(message).toHaveValue('Run the Observer tests, then continue.');
  await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
  const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
  expect(saved.messages.filter(m => m.role === 'user' && m.text === 'Run the Observer tests, then continue.')).toHaveLength(1);
});

for (const decision of ['approve', 'deny'] as const) test(`Observer ${decision === 'approve' ? 'approves' : 'denies'} a real pending request through its exact preview`, async ({ page, request }, testInfo) => {
  const session = await fixture(request);
  await page.setViewportSize({ width: decision === 'approve' ? 1280 : 390, height: 900 });
  await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), decision === 'approve' ? 'light' : 'dark');
  if (decision === 'approve') await voiceMocks(page, session.id, ['Approve it', 'Stop listening']);
  const turn = request.post('/api/agent/message', { data: { sessionId: session.id, participantId: session.primaryAgentId,
    messageId: crypto.randomUUID(), mode: 'agent', text: 'Please edit the readme.', diagramAttachments: [] } });
  let runs: { active: Array<{ runId: string; pendingPermissionCount: number }> } = { active: [] };
  try {
    await expect.poll(async () => {
      runs = await (await request.get(`/api/agent/runs?sessionId=${session.id}`)).json();
      return runs.active.some(run => run.pendingPermissionCount > 0);
    }).toBe(true);
    await page.goto('/arena'); const dialog = await open(page);
    await dialog.getByRole('textbox', { name: 'Ask Observer' }).fill(`${decision} session ${session.id}`);
    await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
    const confirm = dialog.getByRole('button', { name: decision === 'approve' ? 'Approve request' : 'Deny request', exact: true });
    await expect(confirm).toBeVisible();
    await expect(dialog.locator('pre')).toContainText('README.md');
    await dialog.screenshot({ path: testInfo.outputPath(`observer-${decision}.png`), animations: 'disabled' });
    if (decision === 'approve') await dialog.getByRole('button', { name: 'Voice', exact: true }).click();
    else await confirm.click();
    await expect(dialog.getByLabel('Observer conversation')).toContainText(decision === 'approve' ? 'Request approved.' : 'Request denied.');
    expect((await turn).ok()).toBe(true);
  } finally {
    for (const run of runs.active) await request.post('/api/agent/cancel', { data: { runId: run.runId } });
    await turn;
  }
});

test('Observer opens the existing restart confirmation and cancellation submits no build', async ({ page, request }) => {
  await fixture(request);
  let posts = 0;
  await page.route('**/api/codeai-lifecycle**', route => {
    if (route.request().method() === 'POST') posts++;
    return route.fulfill({ json: { available: true, phase: 'idle', releaseId: 'release-a' } });
  });
  await page.goto('/arena'); const dialog = await open(page);
  await dialog.getByRole('textbox', { name: 'Ask Observer' }).fill('Build and restart CodeAI');
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
  const restart = page.getByRole('dialog', { name: 'Build and restart CodeAI?' });
  await expect(restart).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(restart).toContainText('uncommitted changes included');
  await restart.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(posts).toBe(0);
  await open(page);
  await dialog.getByRole('button', { name: 'Build & restart CodeAI', exact: true }).click();
  await expect(restart).toBeVisible();
  expect(posts).toBe(0);
});

test('Observer refuses a stale approval and cancellation keeps the original run identity', async ({ page, request }) => {
  const session = await fixture(request);
  const snapshot = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machine = snapshot.machines.find(m => m.machine.kind === 'local')!;
  machine.sessions = machine.sessions.filter(s => s.id === session.id);
  const runId = crypto.randomUUID(), requestId = crypto.randomUUID();
  const run = { runId, sessionId: session.id, participantId: session.primaryAgentId, state: 'needs-you' as const,
    enqueuedAt: Date.now(), pendingPermissionCount: 1,
    pendingPermissions: [{ requestId, participantId: session.primaryAgentId, tool: 'Bash', detail: 'npm test' }] };
  machine.runs.active = [run];
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.route('**/api/agent/runs?**', route => route.fulfill({ json: machine.runs }));
  let action: object = { kind: 'permission', machineId: machine.machine.id, sessionId: session.id, runId, requestId, decision: 'allow' };
  await page.route('**/api/observer', route => route.fulfill({ json: { answer: 'Review this action.', action,
    mentions: [], total: 1, included: 1, observedAt: new Date().toISOString() } }));
  const decisions: unknown[] = [], cancellations: unknown[] = [];
  await page.route('**/api/agent/permission', route => { decisions.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
  await page.route('**/api/agent/cancel', route => { cancellations.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
  await page.goto('/arena'); const dialog = await open(page);
  const input = dialog.getByRole('textbox', { name: 'Ask Observer' });
  await input.fill('Approve this session'); await input.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Approve request', exact: true })).toBeVisible();
  await input.fill('Send it'); await input.press('Enter');
  await expect(dialog.getByRole('alert').last()).toContainText('There is no message ready to send.');
  await input.fill('Deny it'); await input.press('Enter');
  await expect(dialog.getByRole('alert').last()).toContainText('does not match the current preview');
  expect(decisions).toHaveLength(0);
  run.pendingPermissions[0].requestId = crypto.randomUUID();
  await dialog.getByRole('button', { name: 'Approve request', exact: true }).click();
  await expect(dialog.getByRole('alert').last()).toContainText('changed or was resolved');
  expect(decisions).toHaveLength(0);
  action = { kind: 'cancel-turn', machineId: machine.machine.id, sessionId: session.id, runId };
  await input.fill('Cancel this turn instead'); await input.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Cancel turn', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel turn', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Turn cancellation requested.');
  expect(cancellations).toEqual([{ runId }]);
});

for (const theme of ['light', 'dark']) for (const phone of [false, true]) test(`Observer queued correction retains compare-and-save recovery: ${theme} ${phone ? 'phone' : 'desktop'}`, async ({ page, request }, testInfo) => {
  const session = await fixture(request);
  const snapshot = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machine = snapshot.machines.find(m => m.machine.kind === 'local')!;
  machine.sessions = machine.sessions.filter(s => s.id === session.id);
  const runId = crypto.randomUUID(), messageId = crypto.randomUUID();
  machine.runs.active = [{ runId, sessionId: session.id, participantId: session.primaryAgentId, state: 'queued',
    enqueuedAt: Date.now(), pendingPermissionCount: 0, pendingPermissions: [] }];
  session.messages.push({ id: messageId, role: 'user', text: 'Original queued instruction', turn: { runId, lifecycle: 'queued' } } as never);
  await page.setViewportSize({ width: phone ? 390 : 1280, height: phone ? 844 : 900 });
  await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), theme);
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.route('**/api/agent/runs?**', route => route.fulfill({ json: machine.runs }));
  await page.route(`**/api/sessions/${session.id}`, route => route.fulfill({ json: { session } }));
  await page.route('**/api/observer', route => route.fulfill({ json: { answer: 'Review this correction.',
    action: { kind: 'edit-queued', machineId: machine.machine.id, sessionId: session.id, runId, text: 'Corrected queued instruction' },
    mentions: [], total: 1, included: 1, observedAt: new Date().toISOString() } }));
  const edits: unknown[] = [];
  await page.route('**/api/agent/queued-message', route => {
    edits.push(route.request().postDataJSON());
    const message = session.messages.find(m => m.id === messageId)!;
    if (message.role === 'user') message.text = 'Corrected queued instruction';
    machine.runs.active = []; // The edit was saved and its turn finished before response recovery.
    return route.abort();
  });
  await page.goto('/arena'); const dialog = await open(page);
  const input = dialog.getByRole('textbox', { name: 'Ask Observer' });
  await input.fill('Correct the queued message'); await input.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Save correction', exact: true })).toBeVisible();
  await dialog.getByText('Original message', { exact: true }).click();
  await expect(dialog).toContainText('Original queued instruction');
  await dialog.screenshot({ path: testInfo.outputPath(`observer-correction-${theme}-${phone ? 'phone' : 'desktop'}.png`), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(dialog.getByRole('alert').last()).toContainText('outcome is unknown');
  await dialog.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Correction saved.');
  expect(edits).toEqual([{ runId, text: 'Corrected queued instruction', expectedText: 'Original queued instruction' }]);
});

test('observer microphone failure leaves text usable and closing abandons late inference', async ({ page, request }) => {
  await fixture(request);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => Promise.reject(new DOMException('Microphone denied', 'NotAllowedError')) });
  });
  await page.goto('/arena'); const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Voice', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText(/Microphone|Spoken replies|speech voice/i);
  await expect(dialog.getByRole('textbox', { name: 'Ask Observer' })).toBeEditable();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/observer', async route => {
    await gate;
    await route.fulfill({ json: { answer: 'Late answer', mentions: [], total: 1, included: 1, observedAt: new Date().toISOString() } }).catch(() => {});
  });
  await dialog.getByRole('button', { name: 'Briefing', exact: true }).click();
  await expect(dialog).toContainText('Working…');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click(); release();
  await open(page);
  await expect(dialog.getByLabel('Observer conversation')).not.toContainText('Late answer');
});

test('one Voice gesture supports briefing, preview, confirmation and another listening turn', async ({ page, request }) => {
  const session = await fixture(request); await voiceMocks(page, session.id);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/arena'); const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Voice', exact: true }).click();
  await expect(dialog.getByLabel('Observer conversation')).toContainText('Sent.');
  await expect(dialog.getByRole('button', { name: 'Voice', exact: true })).toBeEnabled();
  const stats = await page.evaluate(() => (window as unknown as { observerVoiceStats: { starts: number; spoken: string[] } }).observerVoiceStats);
  expect(stats.starts).toBe(1); expect(stats.spoken).toHaveLength(3);
  const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
  expect(saved.messages.filter(m => m.role === 'user' && m.text === 'Use the existing library and continue.')).toHaveLength(1);
});

test('Observer Voice mute drops the current clip and resumes with the same microphone', async ({ page, request }, testInfo) => {
  const session = await fixture(request);
  await voiceMocks(page, session.id, ['What needs me?'], undefined, true);
  const stats = () => page.evaluate(() => (window as any).observerVoiceStats);
  await page.goto('/arena');
  const dialog = await open(page);
  const start = dialog.getByRole('button', { name: 'Voice', exact: true });
  const mute = dialog.getByRole('button', { name: 'Mute microphone', exact: true });
  const unmute = dialog.getByRole('button', { name: 'Unmute microphone', exact: true });
  const stop = dialog.getByRole('button', { name: 'Stop voice', exact: true });
  await start.click();
  await expect.poll(stats).toMatchObject({ microphoneEnabled: true });
  await page.evaluate(() => (window as any).emitObserverAudio(3));
  await mute.click();
  await expect(dialog.getByRole('status')).toContainText('Microphone muted');
  await page.evaluate(() => (window as any).emitObserverAudio());
  await expect.poll(stats).toMatchObject({ microphoneEnabled: false, transcriptions: 0 });
  await dialog.screenshot({ path: testInfo.outputPath('observer-voice-muted.png'), animations: 'disabled' });
  await unmute.click();
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: true, transcriptions: 0 });
  await page.evaluate(() => (window as any).emitObserverAudio());
  await expect(dialog.getByLabel('Observer conversation')).toContainText('active sessions.');
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: true, transcriptions: 1 });
  await mute.click();
  await stop.click();
  await start.click();
  await expect(mute).toBeVisible();
  await expect.poll(stats).toMatchObject({ starts: 2, microphoneEnabled: true });
});

test('native navigation during voice inference resets audio controls and cannot speak the late answer', async ({ page, request }) => {
  const session = await fixture(request); await voiceMocks(page, session.id);
  await page.goto(`/?session=${session.id}`); const dialog = await open(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/observer', async route => {
    await gate;
    await route.fulfill({ json: { answer: 'Late answer', mentions: [], total: 1, included: 1, observedAt: new Date().toISOString() } }).catch(() => {});
  });
  await dialog.getByRole('button', { name: 'Voice', exact: true }).click();
  await expect(dialog.getByRole('status').first()).toContainText('Thinking');
  await page.evaluate(() => history.pushState(null, '', '/?project=none'));
  await expect(dialog.getByRole('button', { name: 'Stop voice', exact: true })).toHaveCount(0);
  release();
  await expect(dialog.getByRole('textbox', { name: 'Ask Observer' })).toBeEditable();
  expect(await page.evaluate(() => (window as unknown as { observerVoiceStats: { spoken: string[] } }).observerVoiceStats.spoken)).toHaveLength(0);
});
