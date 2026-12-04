import { readNdjson } from '@/features/conversation/ndjson';
import { observerLivePreviewSchema, type ObserverLiveEvent, type ObserverLivePreview } from '@/shared/observer';
import { observerDeliveryNeedsScreen, type ObserverDelivery } from './observerDelivery';
import { readBackLiveDelivery, REVIEW_MESSAGE_ON_SCREEN, type ObserverVoiceMute } from './observerVoice';

export async function runObserverLiveVoice(input: {
  signal: AbortSignal;
  mute: ObserverVoiceMute;
  output: ObserverVoiceMute;
  status(text: string): void;
  speaking(active: boolean): void;
  speech(text: string, speaking: boolean): void;
  message(role: 'user' | 'assistant', text: string): void;
  preview(value: ObserverLivePreview, signal: AbortSignal): Promise<ObserverDelivery | undefined>;
  confirm(delivery: ObserverDelivery, text: string, signal: AbortSignal): Promise<string> | string;
}) {
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection)
    throw new Error('Live voice needs a browser with WebRTC and microphone access over trusted HTTPS or localhost.');

  const lifetime = new AbortController();
  const signal = AbortSignal.any([input.signal, lifetime.signal]);
  const peer = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  let stream: MediaStream | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let setupDeadline: ReturnType<typeof setTimeout> | undefined;
  let audioMeter: ReturnType<typeof setInterval> | undefined;
  let readingBack = false;
  const updateOutput = () => { audio.muted = readingBack || input.output.muted; };
  input.output.addEventListener('change', updateOutput, { signal });
  updateOutput();
  const fail = (message: string) => lifetime.abort(new Error(message));
  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => fail('Live voice lost its connection. Retry Live voice.'), 26_000);
  };
  const close = () => {
    clearTimeout(watchdog);
    clearTimeout(setupDeadline);
    clearInterval(audioMeter);
    peer.close();
    audio.pause();
    audio.srcObject = null;
    stream?.getTracks().forEach(track => track.stop());
  };
  signal.addEventListener('abort', close, { once: true });
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected')
      fail('Live voice lost its audio connection. Retry Live voice.');
  };
  peer.ontrack = ({ streams, track, receiver }) => {
    if (signal.aborted) return;
    audio.srcObject = streams[0] ?? new MediaStream([track]);
    clearInterval(audioMeter);
    audioMeter = setInterval(() => {
      const speaking = !audio.muted && receiver.getSynchronizationSources?.().some(source =>
        performance.now() - source.timestamp < 300 && (source.audioLevel ?? 0) > 0.015);
      input.speaking(Boolean(speaking));
    }, 120);
    void audio.play().catch(() => {
      if (!signal.aborted) fail('This device blocked voice playback. Check its audio settings and retry.');
    });
  };

  try {
    signal.throwIfAborted();
    input.status('Starting microphone…');
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video: false });
    signal.throwIfAborted();
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error('No microphone is available.');
    track.onended = () => fail('The microphone disconnected. Reconnect it and retry Live voice.');
    const updateMicrophone = () => { track.enabled = !input.mute.muted; };
    input.mute.addEventListener('change', updateMicrophone, { signal });
    updateMicrophone();
    const sender = peer.addTrack(track, stream);
    const channel = peer.createDataChannel('oai-events');
    channel.onopen = () => {
      if (signal.aborted) return;
      clearTimeout(setupDeadline);
      input.status('Live · Listening…');
    };
    channel.onclose = () => { if (!signal.aborted) fail('The Live audio session ended. Retry Live voice.'); };

    input.status('Connecting to Codex Live…');
    setupDeadline = setTimeout(() => fail('Could not establish Live audio. Check the network and retry.'), 26_000);
    armWatchdog();
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const response = await fetch('/api/observer/live', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', body: JSON.stringify({ sdp: offer.sdp }), signal });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(data?.error || 'Live voice is unavailable. Check the Codex sign-in and retry.');
    }
    let ready = false;
    let previewWork: Promise<void> | undefined;
    let activePreview: AbortController | undefined;
    let waitingPreview: ObserverLivePreview | undefined;
    const microphone = stream;
    const prepare = async (preview: ObserverLivePreview, previewSignal: AbortSignal) => {
      const readBackSignal = AbortSignal.any([previewSignal, input.mute.captureSignal, input.output.captureSignal]);
      let paused = false;
      try {
        const delivery = await input.preview(preview, previewSignal);
        if (previewSignal.aborted) return;
        if (!delivery) { input.status('Review the preview on screen.'); return; }
        if (readBackSignal.aborted || observerDeliveryNeedsScreen(delivery)) {
          input.status(REVIEW_MESSAGE_ON_SCREEN);
          return;
        }
        paused = readingBack = true;
        updateOutput();
        await sender.replaceTrack(null);
        readBackSignal.throwIfAborted();
        await readBackLiveDelivery({ stream: microphone, delivery, signal: readBackSignal, status: input.status, speech: input.speech,
          confirm: text => input.confirm(delivery, text, readBackSignal) });
      } catch {
        if (!previewSignal.aborted) input.status(REVIEW_MESSAGE_ON_SCREEN);
      } finally {
        if (!signal.aborted && paused) {
          try { await sender.replaceTrack(track); readingBack = false; updateOutput(); }
          catch { fail('Could not resume the microphone. Retry Live voice.'); }
        }
      }
    };
    const showPreviews = async () => {
      while (waitingPreview && !signal.aborted) {
        const preview = waitingPreview;
        waitingPreview = undefined;
        const owner = activePreview = new AbortController();
        await prepare(preview, AbortSignal.any([signal, owner.signal]));
      }
      activePreview = undefined;
    };
    for await (const event of readNdjson<ObserverLiveEvent>(response, 128 * 1024)) {
      signal.throwIfAborted();
      armWatchdog();
      if (event.type === 'ready' && !ready) {
        await peer.setRemoteDescription({ type: 'answer', sdp: event.sdp });
        ready = true;
      } else if (event.type === 'message') {
        input.message(event.role, event.text);
      } else if (event.type === 'preview' && ready) {
        const preview = observerLivePreviewSchema.safeParse(event.preview);
        if (preview.success) {
          waitingPreview = preview.data;
          if (previewWork) activePreview?.abort();
          else previewWork = showPreviews().finally(() => { previewWork = undefined; });
        }
      } else if (event.type === 'error') throw new Error(event.error);
      else if (event.type === 'closed') return;
    }
    throw new Error('Live voice lost its connection. Retry Live voice.');
  } catch (error) {
    throw signal.reason instanceof Error && !input.signal.aborted ? signal.reason : error;
  } finally {
    lifetime.abort();
    close();
  }
}
