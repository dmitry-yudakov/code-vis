import { test, expect, fulfillArenaSnapshot, type APIRequestContext, type Page } from './arena-stream';
import type { ArenaSnapshot, CheckoutsResponse, DurableProject, PublicSession } from '../src/shared/types';
import type { ObserverNewSessionAction } from '../src/shared/observer';

async function fixture(request: APIRequestContext) {
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const { project } = await (await request.post('/api/projects', { data: { name: `Observer ${Date.now()}`, checkoutIds: [checkouts.find(c => c.relativePath === 'alpha')!.id] } })).json();
  const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json() as { session: PublicSession };
  return session;
}
async function open(page: Page, stage = false) {
  const bar = page.getByRole('navigation', { name: 'Views', exact: true });
  await expect(bar).toBeVisible();
  if (!await bar.getByRole('button', { name: 'Deputy', exact: true }).isVisible()) {
    await bar.getByRole('button', { name: 'More', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Deputy', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Deputy', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Deputy', exact: true });
  let surface = panel.or(dialog);
  await expect(surface).toBeVisible();
  if (stage && await panel.isVisible()) {
    await panel.getByRole('button', { name: 'Full screen' }).click();
    surface = dialog;
  }
  if (!stage && !await surface.getByRole('log', { name: 'Deputy conversation' }).isVisible()) {
    await surface.getByRole('button', { name: 'Chat', exact: true }).click();
  }
  return surface;
}

test('Deputy stays in More on phones and returns focus there on close', async ({ page, request }, testInfo) => {
  const session = await fixture(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/arena');
  const bar = page.getByRole('navigation', { name: 'Views', exact: true });
  const more = bar.getByRole('button', { name: 'More', exact: true });
  await expect(more).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Deputy', exact: true })).toHaveCount(0);
  const panel = await open(page);
  const arena = page.getByRole('main', { name: 'Arena', exact: true });
  const card = arena.locator(`a[href="/?session=${session.id}"]`).first();
  const arenaBox = (await arena.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(arenaBox.y + arenaBox.height).toBeLessThanOrEqual(panelBox.y);
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeInViewport();
  await expect(panel.getByRole('textbox', { name: 'Message Deputy' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('arena-deputy-phone.png'), animations: 'disabled' });
  await panel.getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Deputy', exact: true });
  await expect(dialog.getByRole('region', { name: 'Call stage' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Side panel' }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole('button', { name: 'Full screen' })).toBeFocused();
  await panel.getByRole('button', { name: 'Close Deputy', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(more).toBeFocused();
  await open(page, true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(more).toBeFocused();
  await open(page);
  await page.setViewportSize({ width: 650, height: 360 });
  const draft = panel.getByRole('textbox', { name: 'Message Deputy' });
  await draft.fill('A draft in a short window.');
  const voice = panel.getByRole('button', { name: 'Local voice' });
  await voice.scrollIntoViewIfNeeded();
  await expect(voice).toBeInViewport();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeInViewport();

  await page.setViewportSize({ width: 1280, height: 900 });
  const desktopTrigger = bar.getByRole('button', { name: 'Deputy', exact: true });
  await expect(desktopTrigger).toBeVisible();
  await panel.getByRole('button', { name: 'Close Deputy', exact: true }).click();
  await expect(desktopTrigger).toBeFocused();
});

for (const theme of ['light', 'dark']) {
  test(`Deputy keeps Arena usable and preserves the conversation across views in ${theme} mode`, async ({ page, request }, testInfo) => {
    const session = await fixture(request);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(value => localStorage.setItem('code-ai:theme', value), theme);
    let respond!: () => void;
    const pending = new Promise<void>(resolve => { respond = resolve; });
    await page.route('**/api/observer', async route => {
      await pending;
      await route.fulfill({ json: { answer: 'The Arena is ready.', mentions: [], total: 1, included: 1, observedAt: new Date().toISOString() } });
    });
    await page.goto('/arena');
    const arena = page.getByRole('main', { name: 'Arena', exact: true });
    const card = arena.locator(`a[href="/?session=${session.id}"]`).first();
    const trigger = page.getByRole('button', { name: 'Deputy', exact: true });
    await trigger.click();
    const panel = page.getByRole('complementary', { name: 'Deputy', exact: true });
    const fullScreen = panel.getByRole('button', { name: 'Full screen' });
    const dialog = page.getByRole('dialog', { name: 'Deputy', exact: true });
    await expect(fullScreen).toBeFocused();
    await expect(card).toBeVisible();
    const arenaBox = (await arena.boundingBox())!;
    const panelBox = (await panel.boundingBox())!;
    expect(arenaBox.x + arenaBox.width).toBeLessThanOrEqual(panelBox.x);
    expect(panelBox.y).toBe(arenaBox.y);
    const worktrees = arena.getByRole('checkbox', { name: 'Show worktrees separately' });
    const checked = await worktrees.isChecked();
    await worktrees.click();
    await expect(worktrees).toHaveJSProperty('checked', !checked);
    await worktrees.click();
    await card.scrollIntoViewIfNeeded();

    await panel.getByRole('textbox', { name: 'Message Deputy' }).fill('What needs me?');
    await panel.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('Working…');
    await fullScreen.click();
    const sidePanel = dialog.getByRole('button', { name: 'Side panel' });
    await expect(sidePanel).toBeFocused();
    await expect(dialog.getByRole('region', { name: 'Call stage' })).toBeVisible();
    await expect(arena).toHaveCount(0);
    respond();
    await expect(dialog.getByRole('log')).toContainText('The Arena is ready.');
    await dialog.getByRole('textbox', { name: 'Message Deputy' }).fill('Keep this draft.');
    await sidePanel.click();
    await expect(fullScreen).toBeFocused();
    await expect(panel.getByRole('textbox', { name: 'Message Deputy' })).toHaveValue('Keep this draft.');
    await expect(panel.getByRole('log')).toContainText('The Arena is ready.');
    await expect(card).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('arena-deputy.png'), animations: 'disabled' });

    await fullScreen.press('Escape');
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(panel.getByRole('textbox', { name: 'Message Deputy' })).toHaveValue('Keep this draft.');
  });
}

async function voiceMocks(page: Page, sessionId: string, commands?: string[],
  live?: { machineId: string; whisper?: boolean; stall?: boolean; correction?: string; newSession?: ObserverNewSessionAction;
    proposalText?: string; screenOnly?: true; remoteAudio?: boolean }, manualCapture = false) {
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
      if (live.remoteAudio) Object.defineProperty(window, 'Audio', { value: class {
        async play() {}
        pause() {}
      } });
      class Peer {
        channel = { onopen: () => {} };
        ontrack?: (event: object) => void;
        addTrack() {
          stats.sendingLiveAudio = true;
          return { replaceTrack: async (track: unknown) => { stats.sendingLiveAudio = Boolean(track); } };
        }
        createDataChannel() { return this.channel; }
        async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
        async setLocalDescription() {}
        async setRemoteDescription() {
          if (!live?.stall) this.channel.onopen();
          if (live?.remoteAudio) this.ontrack?.({ streams: [{}], receiver: {
            getSynchronizationSources: () => [{ timestamp: performance.now(), audioLevel: 0.1 }],
          } });
        }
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
            if (live.remoteAudio) send({ type: 'message', role: 'assistant', text: 'Here is your briefing.' });
            else if (!live.stall) send({ type: 'preview', preview: live.newSession ? { action: live.newSession }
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

test('Deputy keeps one active call when switching views and releases it on leaving Arena', async ({ page, request }) => {
  const session = await fixture(request);
  await page.setViewportSize({ width: 1280, height: 900 });
  await voiceMocks(page, session.id, ['What needs me?'], undefined, true);
  await page.goto('/arena');
  const panel = await open(page);
  const stats = () => page.evaluate(() => (window as any).observerVoiceStats);
  await panel.getByRole('button', { name: 'Local voice' }).click();
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: true });
  await page.evaluate(() => (window as any).emitObserverAudio());
  await expect(panel.getByLabel('Call captions')).toContainText('active sessions.');
  await panel.getByRole('button', { name: 'Mute microphone' }).click();
  await panel.getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Deputy', exact: true });
  await expect(dialog.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Side panel' }).click();
  await panel.getByRole('button', { name: 'Unmute microphone' }).click();
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: true });
  await expect(panel.getByRole('log')).toContainText('active sessions.');

  const arena = page.getByRole('main', { name: 'Arena', exact: true });
  await arena.getByRole('tab', { name: 'Archived' }).click();
  await expect(page).toHaveURL(/\/arena\/archived$/);
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: true });
  await arena.getByRole('tab', { name: /^Active/ }).click();
  await arena.locator(`a[href="/?session=${session.id}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`session=${session.id}`));
  await expect(panel).toBeHidden();
  await expect(dialog).toBeHidden();
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: false });
  await page.goBack();
  await expect(page.getByRole('main', { name: 'Arena', exact: true })).toBeVisible();
  await expect(panel).toBeHidden();
  const reopened = await open(page);
  await expect(reopened.getByRole('log')).toContainText('active sessions.');
  await expect(reopened.getByRole('textbox', { name: 'Message Deputy' })).toBeEditable();
});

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
      await observer.getByRole('textbox', { name: 'Message Deputy' }).fill(question);
      await observer.getByRole('button', { name: 'Send message', exact: true }).click();
    } else await observer.getByRole('button', { name: mode === 'Voice' ? 'Local voice' : mode, exact: true }).click();
    const setup = page.getByRole('dialog', { name: 'New session', exact: true });
    const first = setup.getByRole('textbox', { name: 'First message' });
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
  const first = setup.getByRole('textbox', { name: 'First message' });
  await first.fill('Keep the existing setup draft.');
  await setup.getByRole('button', { name: 'Close setup', exact: true }).click();
  const observer = await open(page);
  const ask = observer.getByRole('textbox', { name: 'Message Deputy' });
  const requestText = `queue a new session in ${project.name} to Try the new task.`;
  await ask.fill(requestText);
  await observer.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(observer.getByRole('alert')).toContainText('Review the pending draft');
  await expect(ask).toHaveValue(requestText);
  await expect(setup).toBeHidden();
  await observer.getByRole('button', { name: 'Close Deputy', exact: true }).click();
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
    await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
    const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
    expect(saved.messages.filter(message => message.role === 'user' && message.text === 'Continue from the saved checkpoint.')).toHaveLength(1);
    const spoken = await page.evaluate(() => (window as any).observerVoiceStats.spoken as string[]);
    expect(spoken[0]).toContain('Continue from the saved checkpoint.');
    await dialog.screenshot({ path: testInfo.outputPath('observer-live.png') });
    await dialog.getByRole('button', { name: 'Leave call', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).observerVoiceStats.closed)).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Leave call', exact: true })).toBeHidden();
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
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Send it');
  const before = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
  expect(before.messages).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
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
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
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
    await dialog.getByRole('button', { name: mode === 'Voice' ? 'Local voice' : mode, exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Review the message on screen.' })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Message to session' })).toHaveValue(text);
    expect(await page.evaluate(() => (window as any).observerVoiceStats)).toMatchObject({
      spoken: [], transcriptions: mode === 'Live voice' ? 0 : 1, sendingLiveAudio: mode === 'Live voice',
    });
    if (mode === 'Live voice') await dialog.getByRole('button', { name: 'Leave call', exact: true }).click();
    if (screenOnly) {
      await page.reload();
      await open(page);
    }
    await expect(dialog.getByRole('textbox', { name: 'Message to session' })).toBeEditable();
    await dialog.getByRole('button', { name: 'Local voice', exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Review the message on screen.' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Leave call', exact: true })).toBeHidden();
    expect(await page.evaluate(() => (window as any).observerVoiceStats)).toMatchObject({
      spoken: [], transcriptions: mode === 'Live voice' ? 1 : 2, sendingLiveAudio: false,
    });
    const readSession = async () => (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
    expect((await readSession()).messages).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
    await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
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
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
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
    await expect(dialog.getByLabel('Deputy conversation')).toContainText('active sessions.');
    await dialog.getByRole('textbox', { name: 'Message Deputy', exact: true }).fill(`Tell session ${session.id} to use the existing library and continue`);
    await dialog.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Send follow-up', exact: true })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Message to session' })).toHaveValue('Use the existing library and continue.');
    await dialog.screenshot({ path: testInfo.outputPath(`observer-${theme}-${phone ? 'phone' : 'desktop'}.png`) });
    await dialog.getByRole('button', { name: 'Send follow-up', exact: true }).click();
    await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
    const saved = (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
    expect(saved.messages.filter(m => m.role === 'user' && m.text === 'Use the existing library and continue.')).toHaveLength(1);
    await dialog.getByRole('textbox', { name: 'Message Deputy' }).fill(`What did session ${session.id} finish?`);
    await dialog.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(dialog.getByLabel('Deputy conversation')).toContainText('Recent saved text includes the existing library follow-up.');
    await dialog.getByRole('button', { name: 'Close Deputy', exact: true }).click();
    await expect(composer).toHaveValue('Keep my ordinary draft');
    await open(page);
    await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
  });
}

test('observer errors preserve text and reload keeps a frozen exact-delivery preview', async ({ page, request }) => {
  const session = await fixture(request);
  await page.goto('/arena'); const dialog = await open(page);
  const input = dialog.getByRole('textbox', { name: 'Message Deputy' });
  await input.fill('[observer-invalid]'); await dialog.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('invalid answer'); await expect(input).toHaveValue('[observer-invalid]');
  await input.fill(`Tell session ${session.id} to continue`); await dialog.getByRole('button', { name: 'Send message', exact: true }).click();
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
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('active sessions.');
  await expect(dialog.getByRole('button', { name: 'Check delivery' })).toBeVisible();
  await page.unroute('**/api/agent/message');
  await dialog.getByRole('button', { name: 'Retry send', exact: true }).click();
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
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
  await expect(dialog).toContainText('Text and Local voice share session excerpts with Codex.');
});

for (const phone of [false, true]) test(`Deputy raised hands review the exact request on ${phone ? 'phone' : 'desktop'}`, async ({ page, request }, testInfo) => {
  const session = await fixture(request);
  const snapshot = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const home = snapshot.machines.find(entry => entry.machine.kind === 'local')!;
  const summary = home.sessions.find(entry => entry.id === session.id)!;
  const failed = { ...summary, id: crypto.randomUUID(), title: 'Failed documentation check', lastActivity: {
    messageId: crypto.randomUUID(), createdAt: new Date().toISOString(), status: 'failed' as const,
  } };
  home.sessions = [summary, failed, { ...summary, id: crypto.randomUUID(), title: 'Idle draft' }];
  const runId = crypto.randomUUID();
  const first = { requestId: crypto.randomUUID(), participantId: session.primaryAgentId, tool: 'Bash', detail: 'npm run lint' };
  const second = { ...first, requestId: crypto.randomUUID(), tool: 'Edit', detail: 'Edit the notes.' };
  home.runs.active = [{ runId, sessionId: session.id, participantId: session.primaryAgentId, state: 'needs-you',
    enqueuedAt: Date.now(), pendingPermissionCount: 2, pendingPermissions: [first, second] }];
  await page.route('**/api/arena', route => fulfillArenaSnapshot(route, { json: snapshot }));
  await page.route('**/api/agent/runs?**', route => route.fulfill({ json: home.runs }));
  const decisions: unknown[] = [];
  await page.route('**/api/agent/permission', route => { decisions.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
  await page.setViewportSize({ width: phone ? 390 : 1280, height: 844 });
  await page.addInitScript(theme => localStorage.setItem('code-ai:theme', theme), phone ? 'dark' : 'light');
  await page.goto('/arena');
  const dialog = await open(page, true);
  const stage = dialog.getByRole('region', { name: 'Call stage' });
  const chat = dialog.getByRole('log', { name: 'Deputy conversation' });
  await expect(stage.getByRole('heading', { name: 'Raised hands · 3' })).toBeVisible();
  await expect(stage.getByRole('link', { name: 'Open Failed documentation check' })).toBeVisible();
  await expect(stage.getByRole('link', { name: 'Idle draft · Idle' })).toBeVisible();
  if (phone) await expect(chat).toBeHidden();
  else await expect(chat).toBeVisible();
  await dialog.screenshot({ path: testInfo.outputPath('deputy-stage.png'), animations: 'disabled' });

  await stage.getByRole('button', { name: /Review approval.*Bash/ }).click();
  await expect(dialog.locator('pre')).toHaveText(first.detail);
  expect(decisions).toEqual([]);
  first.detail = 'npm test';
  await dialog.getByRole('button', { name: 'Approve request' }).click();
  await expect(dialog.getByRole('alert').last()).toContainText('changed or was resolved');
  expect(decisions).toEqual([]);
  await dialog.getByRole('button', { name: 'Discard preview' }).click();
  if (phone) await dialog.getByRole('button', { name: 'Show stage' }).click();
  await stage.getByRole('button', { name: /Review approval.*Edit/ }).click();
  await expect(dialog.locator('pre')).toHaveText(second.detail);
  await dialog.getByRole('button', { name: 'Deny request' }).click();
  await expect(chat).toContainText('Request denied.');
  expect(decisions).toEqual([{ runId, requestId: second.requestId, decision: 'deny' }]);
});

test('Deputy captions remain available with Local replies muted and chat stays usable after leaving', async ({ page, request }, testInfo) => {
  const session = await fixture(request);
  await voiceMocks(page, session.id, ['What needs me?', 'What needs me?'], undefined, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/arena');
  const dialog = await open(page, true);
  const stats = () => page.evaluate(() => (window as any).observerVoiceStats);
  const captions = dialog.getByLabel('Call captions');
  await dialog.getByRole('button', { name: 'Local voice' }).click();
  await expect.poll(stats).toMatchObject({ starts: 1, microphoneEnabled: true });
  await dialog.getByRole('button', { name: 'Mute spoken replies' }).click();
  await page.evaluate(() => (window as any).emitObserverAudio());
  await expect(captions).toContainText('active sessions.');
  await expect.poll(stats).toMatchObject({ microphoneEnabled: true, transcriptions: 1, spoken: [] });
  await dialog.screenshot({ path: testInfo.outputPath('deputy-captions.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Captions', exact: true }).click();
  await expect(captions).toBeHidden();
  await dialog.getByRole('button', { name: 'Unmute spoken replies' }).click();
  await page.evaluate(() => (window as any).emitObserverAudio());
  await expect.poll(async () => (await stats()).spoken.length).toBe(1);
  await dialog.getByRole('button', { name: 'Leave call' }).click();
  await expect.poll(stats).toMatchObject({ microphoneEnabled: false });
  await dialog.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(dialog.getByRole('img', { name: 'Spoken message' })).toHaveCount(2);
  await expect(dialog.getByRole('textbox', { name: 'Message Deputy' })).toBeEditable();
});

test('muting Deputy Live replies disarms a spoken confirmation and leaves the exact preview available', async ({ page, request }) => {
  const session = await fixture(request);
  const { machines } = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machineId = machines.find(entry => entry.machine.kind === 'local')!.machine.id;
  await voiceMocks(page, session.id, ['Send it'], { machineId }, true);
  await page.goto('/arena');
  const dialog = await open(page);
  const stats = () => page.evaluate(() => (window as any).observerVoiceStats);
  await dialog.getByRole('button', { name: 'Live voice' }).click();
  await expect.poll(stats).toMatchObject({ confirmationEnabled: true, sendingLiveAudio: false });
  await dialog.getByRole('button', { name: 'Mute spoken replies' }).click();
  await expect.poll(stats).toMatchObject({ confirmationEnabled: false, sendingLiveAudio: true, transcriptions: 0, closed: false });
  await expect(dialog.getByRole('status')).toContainText('Review the message on screen.');
  expect((await (await request.get(`/api/sessions/${session.id}`)).json()).session.messages).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Send follow-up' }).click();
  await expect(dialog.getByRole('log', { name: 'Deputy conversation' })).toContainText('Sent.');
});

test('Deputy keeps Live audio when switching views and indicates unmuted speech', async ({ page, request }) => {
  const { machines } = await (await request.get('/api/arena')).json() as ArenaSnapshot;
  const machineId = machines.find(entry => entry.machine.kind === 'local')!.machine.id;
  await voiceMocks(page, '', [], { machineId, remoteAudio: true });
  await page.goto('/arena');
  const panel = await open(page);
  await panel.getByRole('button', { name: 'Live voice' }).click();
  await expect(panel.getByLabel('Call captions')).toHaveText('Here is your briefing.');
  await panel.getByRole('button', { name: 'Full screen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Deputy', exact: true });
  const speaking = dialog.locator('[data-speaking=true]');
  await expect(speaking).toBeVisible();
  await expect(dialog.getByLabel('Call captions')).toHaveText('Here is your briefing.');
  await dialog.getByRole('button', { name: 'Mute spoken replies' }).click();
  await expect(speaking).toBeHidden();
  await expect(dialog.getByRole('log', { name: 'Deputy conversation' })).toContainText('Here is your briefing.');
  await dialog.getByRole('button', { name: 'Unmute spoken replies' }).click();
  await expect(speaking).toBeVisible();
  await dialog.getByRole('button', { name: 'Side panel' }).click();
  await expect(panel.getByRole('log')).toContainText('Here is your briefing.');
  await expect.poll(() => page.evaluate(() => (window as any).observerVoiceStats))
    .toMatchObject({ starts: 1, sendingLiveAudio: true, closed: false });
});

test('a later Local briefing does not authorize an unheard follow-up', async ({ page, request }) => {
  const session = await fixture(request);
  await voiceMocks(page, session.id, [`Tell session ${session.id} to continue`, 'What needs me?', 'Send it'], undefined, true);
  await page.goto('/arena');
  const dialog = await open(page);
  const stats = () => page.evaluate(() => (window as any).observerVoiceStats);
  const emit = () => page.evaluate(() => (window as any).emitObserverAudio());
  await dialog.getByRole('button', { name: 'Local voice' }).click();
  await expect(dialog.getByRole('status')).toContainText('Listening…');
  await dialog.getByRole('button', { name: 'Mute spoken replies' }).click();
  await emit();
  await expect(dialog.getByRole('textbox', { name: 'Message to session' })).toHaveValue('Use the existing library and continue.');
  await expect.poll(stats).toMatchObject({ microphoneEnabled: true, transcriptions: 1, spoken: [] });
  await dialog.getByRole('button', { name: 'Unmute spoken replies' }).click();
  await emit();
  await expect.poll(async () => (await stats()).spoken.length).toBe(1);
  await expect.poll(stats).toMatchObject({ microphoneEnabled: true, transcriptions: 2 });
  await emit();
  await expect(dialog.getByRole('status')).toContainText('Review the message on screen.');
  const readSession = async () => (await (await request.get(`/api/sessions/${session.id}`)).json()).session as PublicSession;
  expect((await readSession()).messages).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Send follow-up' }).click();
  await expect(dialog.getByRole('log', { name: 'Deputy conversation' })).toContainText('Sent.');
  expect((await readSession()).messages.filter(message => message.role === 'user')).toHaveLength(1);
});

test('Observer revises an unsent message conversationally and preserves direct edits on failure', async ({ page, request }) => {
  const session = await fixture(request);
  await page.goto('/arena'); const dialog = await open(page);
  const input = dialog.getByRole('textbox', { name: 'Message Deputy' });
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
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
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
    await dialog.getByRole('textbox', { name: 'Message Deputy' }).fill(`${decision} session ${session.id}`);
    await dialog.getByRole('button', { name: 'Send message', exact: true }).click();
    const confirm = dialog.getByRole('button', { name: decision === 'approve' ? 'Approve request' : 'Deny request', exact: true });
    await expect(confirm).toBeVisible();
    await expect(dialog.locator('pre')).toContainText('README.md');
    await dialog.screenshot({ path: testInfo.outputPath(`observer-${decision}.png`), animations: 'disabled' });
    if (decision === 'approve') await dialog.getByRole('button', { name: 'Local voice', exact: true }).click();
    else await confirm.click();
    await expect(dialog.getByLabel('Deputy conversation')).toContainText(decision === 'approve' ? 'Request approved.' : 'Request denied.');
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
  await dialog.getByRole('textbox', { name: 'Message Deputy' }).fill('Build and restart CodeAI');
  await dialog.getByRole('button', { name: 'Send message', exact: true }).click();
  const restart = page.getByRole('dialog', { name: 'Build and restart CodeAI?' });
  await expect(restart).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(restart).toContainText('uncommitted changes included');
  await restart.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(posts).toBe(0);
  await open(page);
  await dialog.getByRole('button', { name: 'Deputy actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Build & restart CodeAI', exact: true }).click();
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
  const input = dialog.getByRole('textbox', { name: 'Message Deputy' });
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
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Turn cancellation requested.');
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
  const input = dialog.getByRole('textbox', { name: 'Message Deputy' });
  await input.fill('Correct the queued message'); await input.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Save correction', exact: true })).toBeVisible();
  await dialog.getByText('Original message', { exact: true }).click();
  await expect(dialog).toContainText('Original queued instruction');
  await dialog.screenshot({ path: testInfo.outputPath(`observer-correction-${theme}-${phone ? 'phone' : 'desktop'}.png`), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(dialog.getByRole('alert').last()).toContainText('outcome is unknown');
  await dialog.getByRole('button', { name: 'Save correction', exact: true }).click();
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Correction saved.');
  expect(edits).toEqual([{ runId, text: 'Corrected queued instruction', expectedText: 'Original queued instruction' }]);
});

test('observer microphone failure leaves text usable and closing abandons late inference', async ({ page, request }) => {
  await fixture(request);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => Promise.reject(new DOMException('Microphone denied', 'NotAllowedError')) });
  });
  await page.goto('/arena'); const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Local voice', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText(/Microphone|Spoken replies|speech voice/i);
  await expect(dialog.getByRole('textbox', { name: 'Message Deputy' })).toBeEditable();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/observer', async route => {
    await gate;
    await route.fulfill({ json: { answer: 'Late answer', mentions: [], total: 1, included: 1, observedAt: new Date().toISOString() } }).catch(() => {});
  });
  await dialog.getByRole('button', { name: 'Briefing', exact: true }).click();
  await expect(dialog).toContainText('Working…');
  await dialog.getByRole('button', { name: 'Close Deputy', exact: true }).click(); release();
  await open(page);
  await expect(dialog.getByLabel('Deputy conversation')).not.toContainText('Late answer');
});

test('one Voice gesture supports briefing, preview, confirmation and another listening turn', async ({ page, request }) => {
  const session = await fixture(request); await voiceMocks(page, session.id);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/arena'); const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Local voice', exact: true }).click();
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('Sent.');
  await expect(dialog.getByRole('button', { name: 'Leave call', exact: true })).toBeHidden();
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
  const start = dialog.getByRole('button', { name: 'Local voice', exact: true });
  const mute = dialog.getByRole('button', { name: 'Mute microphone', exact: true });
  const unmute = dialog.getByRole('button', { name: 'Unmute microphone', exact: true });
  const stop = dialog.getByRole('button', { name: 'Leave call', exact: true });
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
  await expect(dialog.getByLabel('Deputy conversation')).toContainText('active sessions.');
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
  await dialog.getByRole('button', { name: 'Local voice', exact: true }).click();
  await expect(dialog.getByRole('status').first()).toContainText('Thinking');
  await page.evaluate(() => history.pushState(null, '', '/?project=none'));
  await expect(dialog.getByRole('button', { name: 'Leave call', exact: true })).toHaveCount(0);
  release();
  await expect(dialog.getByRole('textbox', { name: 'Message Deputy' })).toBeEditable();
  expect(await page.evaluate(() => (window as unknown as { observerVoiceStats: { spoken: string[] } }).observerVoiceStats.spoken)).toHaveLength(0);
});
