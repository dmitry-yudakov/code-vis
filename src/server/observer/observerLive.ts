import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getConfig } from '@/server/config';
import { buildCodexAppServerArgs, codexChatGptEnvironment, codexIsolationIssue, codexMcpServerNames, codexThreadConfig,
  codexThreadPolicyIssue, codexTurnSecurity } from '@/server/agents/codexInvocation';
import { createRunDirectory, removeRunDirectory } from '@/server/storage/tempAttachments';
import { containsCyrillic, type ObserverLiveEvent, type ObserverRequest } from '@/shared/observer';
import { answerObserverLive } from './observerLiveAnswer';

type RpcRecord = Record<string, unknown>;
const record = (value: unknown): RpcRecord => value && typeof value === 'object' ? value as RpcRecord : {};
const state = globalThis as typeof globalThis & { codeAiLiveObserverActive?: boolean };
const MAX_LINE = 1024 * 1024;

const INSTRUCTIONS = 'CodeAI handles workspace requests. Acknowledge the handoff in one word. Do not use any tools.';

class LiveObserverError extends Error {}

async function connect(sdp: string, stopping: AbortController, emit: (event: ObserverLiveEvent) => void,
  authorized: () => Promise<boolean>) {
  const config = getConfig();
  const directory = await createRunDirectory(config.dataDir);
  const signal = stopping.signal;
  let child: ReturnType<typeof spawn> | undefined;
  let threadId: string | undefined;
  let exited: Promise<void> | undefined;
  let ready = false;
  let handoffWork: Promise<void> | undefined;
  let activeQuestion: AbortController | undefined;
  let waitingQuestion: string | undefined;
  const handoffs = new Set<string>();
  const history: ObserverRequest['history'] = [];
  const startup = setTimeout(() => stopping.abort(new LiveObserverError('Live voice connection timed out. Retry Live voice.')), 20_000);
  const lifetime = setTimeout(() => stopping.abort(new LiveObserverError('Live voice reached its 30-minute limit. Start a new call to continue.')), 30 * 60_000);
  try {
    signal.throwIfAborted();
    const app = child = spawn(config.codexBin, buildCodexAppServerArgs('guarded', true), {
      cwd: directory, env: codexChatGptEnvironment(), shell: false, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const input = app.stdin!;
    let nextId = 1;
    const pending = new Map<number, { resolve(value: RpcRecord): void; reject(error: unknown): void }>();
    const ended = new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => {
        for (const request of pending.values()) request.reject(signal.reason);
        pending.clear();
        if (signal.reason instanceof Error) reject(signal.reason);
        else resolve();
      }, { once: true });
    });
    void ended.catch(() => undefined);
    const fail = (error = new LiveObserverError('Codex ended the Live call. Try again or update the home machine’s Codex CLI.')) => stopping.abort(error);
    exited = new Promise(resolve => app.once('close', () => { fail(); resolve(); }));
    app.on('error', () => fail(new LiveObserverError('Could not start Codex on the home machine. Check Machine settings.')));
    input.on('error', () => fail());
    const send = (message: RpcRecord) => input.write(`${JSON.stringify(message)}\n`);
    const request = (method: string, params: RpcRecord) => {
      signal.throwIfAborted();
      return new Promise<RpcRecord>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    };
    let buffer = '';
    async function speak(text: string) {
      const deadline = setTimeout(() => fail(new LiveObserverError('Codex did not accept the spoken reply. Retry Live voice.')), 5000);
      try { await request('thread/realtime/appendSpeech', { threadId, text: text.slice(0, 1200) }); }
      finally { clearTimeout(deadline); }
    }

    async function answer(text: string, questionSignal: AbortSignal) {
      if (!await authorized()) throw new LiveObserverError('Pair this device again to continue.');
      questionSignal.throwIfAborted();
      if (!text || text.length > 8000) { await speak('Please repeat that request.'); return; }
      const utterance = { role: 'user' as const, text: text.slice(0, 4000) };
      const prior = history.slice(-6);
      history.push(utterance);
      if (history.length > 6) history.shift();
      emit({ type: 'message', ...utterance });
      let speech: string;
      try {
        const result = await answerObserverLive(text, prior, questionSignal, config);
        if (!await authorized()) throw new LiveObserverError('Pair this device again to continue.');
        questionSignal.throwIfAborted();
        if (result.proposal) emit({ type: 'preview', preview: {
          proposal: result.proposal, ...(containsCyrillic(text) ? { screenOnly: true } : {}),
        } });
        if (result.action && result.action.kind !== 'build-and-restart') emit({ type: 'preview', preview: { action: result.action } });
        speech = result.action?.kind === 'build-and-restart' ? 'Open Build and restart CodeAI in Deputy to review this request.'
          : result.proposal || result.action ? 'Review the preview in CodeAI.' : result.answer;
        history.push({ role: 'assistant', text: result.answer });
        if (history.length > 6) history.shift();
      } catch (error) {
        if (questionSignal.aborted || error instanceof LiveObserverError) throw error;
        speech = 'Deputy could not answer that request. Ask again in a moment.';
      }
      await speak(speech);
    }

    async function drainHandoffs() {
      while (waitingQuestion !== undefined && !signal.aborted) {
        const text = waitingQuestion;
        waitingQuestion = undefined;
        const question = activeQuestion = new AbortController();
        try { await answer(text, AbortSignal.any([signal, question.signal])); }
        catch (error) {
          if (error instanceof LiveObserverError) { fail(error); return; }
          if (!question.signal.aborted && !signal.aborted) { fail(); return; }
        }
      }
      activeQuestion = undefined;
    }

    function receive(line: string) {
      const message = record(JSON.parse(line));
      const params = record(message.params);
      if (typeof message.method !== 'string') {
        const waiter = typeof message.id === 'number' ? pending.get(message.id) : undefined;
        if (!waiter) return;
        pending.delete(message.id as number);
        if (message.error) waiter.reject(new LiveObserverError('Codex rejected the Live request. Check the ChatGPT sign-in and update Codex if needed.'));
        else waiter.resolve(record(message.result));
        return;
      }
      if (message.id !== undefined) {
        fail(new LiveObserverError('The Live thread requested an unsupported capability.'));
        return;
      }
      if (!threadId || params.threadId !== threadId) return;
      if (message.method === 'thread/realtime/sdp' && !ready && typeof params.sdp === 'string' && params.sdp.length <= 60_000) {
        ready = true;
        clearTimeout(startup);
        emit({ type: 'ready', sdp: params.sdp });
      }
      if (message.method === 'thread/realtime/closed') stopping.abort(ready ? undefined : new LiveObserverError('Codex closed the Live connection before it was ready.'));
      if (message.method === 'thread/realtime/error') fail();
      if (message.method === 'item/started' && ['commandExecution', 'fileChange', 'mcpToolCall', 'collabAgentToolCall', 'webSearch', 'hookPrompt'].includes(String(record(params.item).type))) {
        fail(new LiveObserverError('The Live thread attempted an unsupported capability.'));
      }
      if (message.method === 'thread/realtime/transcript/done' && params.role === 'assistant'
        && typeof params.text === 'string' && params.text.trim()) {
        emit({ type: 'message', role: 'assistant', text: params.text.slice(0, 4000) });
      }
      if (message.method === 'thread/realtime/itemAdded' && ready) {
        const item = record(params.item);
        const id = item.handoff_id;
        if (item.type !== 'handoff_request' || typeof id !== 'string' || id.length > 200 || handoffs.has(id)) return;
        if (handoffs.size >= 1024) {
          fail(new LiveObserverError('Start a new Live call to continue.'));
          return;
        }
        handoffs.add(id);
        waitingQuestion = typeof item.input_transcript === 'string' ? item.input_transcript.slice(0, 8001).trim() : '';
        if (handoffWork) activeQuestion?.abort();
        else handoffWork = drainHandoffs().finally(() => { handoffWork = undefined; });
      }
    }
    app.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      if (signal.aborted) return;
      try {
        buffer += chunk;
        let newline = buffer.indexOf('\n');
        while (newline >= 0 && !signal.aborted) {
          if (newline > MAX_LINE) throw new Error('Oversized event');
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim()) receive(line);
          newline = buffer.indexOf('\n');
        }
        if (buffer.length > MAX_LINE) throw new Error('Oversized event');
      } catch { fail(); }
    });

    await request('initialize', {
      clientInfo: { name: 'cartograph_web2', title: 'CodeAI', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized', params: {} });
    const account = record((await request('account/read', { refreshToken: false })).account);
    if (account.type !== 'chatgpt') throw new LiveObserverError('Run codex login on the home machine and sign in with ChatGPT to use Live voice.');
    const mcpQuery = { cursor: null, limit: 100, detail: 'toolsAndAuthOnly' };
    const [mcp, hooks, skills] = await Promise.all([
      request('mcpServerStatus/list', mcpQuery),
      request('hooks/list', { cwds: [directory] }),
      request('skills/list', { cwds: [directory], forceReload: true }),
    ]);
    const names = codexMcpServerNames(mcp);
    if (!names || codexIsolationIssue({ mcp: { data: [] }, hooks, skills }))
      throw new LiveObserverError('Codex could not verify the Live thread’s tool isolation.');
    const policy = codexTurnSecurity('ask');
    const result = await request('thread/start', {
      cwd: directory, sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, ephemeral: true,
      serviceName: 'cartograph_web2', modelProvider: 'openai',
      baseInstructions: INSTRUCTIONS, developerInstructions: INSTRUCTIONS,
      config: { ...codexThreadConfig(names, policy, 'guarded', true), model_reasoning_effort: 'low' },
    });
    const id = record(result.thread).id;
    if (typeof id !== 'string' || codexThreadPolicyIssue(result, directory, policy))
      throw new LiveObserverError('Codex did not apply the required read-only Live thread policy.');
    threadId = id;
    const scopedMcp = await request('mcpServerStatus/list', { ...mcpQuery, threadId });
    if (codexIsolationIssue({ mcp: scopedMcp, hooks, skills }))
      throw new LiveObserverError('Codex could not isolate Live voice from external tools.');
    if (!await authorized()) throw new LiveObserverError('Pair this device again to continue.');
    await request('thread/realtime/start', {
      threadId, version: 'v3', outputModality: 'audio', voiceSessionId: randomUUID(),
      includeStartupContext: false, clientManagedHandoffs: true, realtimeStartInstructions: INSTRUCTIONS,
      prompt: 'You are Deputy, CodeAI’s workspace assistant. Be concise. Delegate all requests about session facts and controls. Wait for CodeAI’s answer before giving workspace details. Only CodeAI confirms actions.',
      transport: { type: 'webrtc', sdp },
    });
    await ended;
  } catch (error) {
    if (!signal.aborted) stopping.abort(error);
    const reason = signal.reason;
    if (reason instanceof LiveObserverError) emit({ type: 'error', error: reason.message });
    else if (reason instanceof Error && reason.name !== 'AbortError') emit({ type: 'error', error: 'Live voice is unavailable. Retry or use Voice or text.' });
  } finally {
    clearTimeout(startup);
    clearTimeout(lifetime);
    if (child && exited) {
      if (threadId && child.stdin?.writable && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify({ id: 999, method: 'thread/realtime/stop', params: { threadId } })}\n`);
        await Promise.race([exited, delay(400)]);
      }
      child.stdin?.end();
      child.kill('SIGTERM');
      await Promise.race([exited, delay(500)]);
      child.kill('SIGKILL');
      await exited;
    }
    await handoffWork;
    await removeRunDirectory(directory).catch(() => undefined);
  }
}

export function openObserverLive(sdp: string, request: Request, authorized: () => Promise<boolean>): ReadableStream<Uint8Array> | undefined {
  if (state.codeAiLiveObserverActive) return;
  state.codeAiLiveObserverActive = true;
  const stop = new AbortController();
  const abort = () => stop.abort();
  request.signal.addEventListener('abort', abort, { once: true });
  if (request.signal.aborted) abort();
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      const emit = (event: ObserverLiveEvent) => {
        if (controller.desiredSize === null) return;
        if (controller.desiredSize <= 0) { stop.abort(); return; }
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      let checking = false;
      const heartbeat = setInterval(() => {
        if (checking || stop.signal.aborted) return;
        checking = true;
        void authorized().then(ok => {
          if (ok) emit({ type: 'heartbeat' });
          else stop.abort(new LiveObserverError('This device is no longer paired.'));
        }, () => stop.abort(new LiveObserverError('Could not check device access.'))).finally(() => { checking = false; });
      }, 10_000);
      void connect(sdp, stop, emit, authorized).catch(() => {
        emit({ type: 'error', error: 'Could not start Live voice on the home machine.' });
      }).finally(() => {
        clearInterval(heartbeat);
        request.signal.removeEventListener('abort', abort);
        state.codeAiLiveObserverActive = false;
        if (controller.desiredSize !== null) {
          emit({ type: 'closed' });
          controller.close();
        }
      });
    },
    cancel: abort,
  }, { highWaterMark: 32 });
}
