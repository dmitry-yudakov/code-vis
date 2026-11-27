# Story 156 — Talk to Observer with GPT-Live

**Status:** In progress · **Type:** Full-stack · **Depends on:** [Story 147](STORY-20261117-global-observer.md) and [Story 148](STORY-20261118-observer-session-actions.md)

## Motivation

Ask what needs attention, interrupt a briefing and send a follow-up while away from the desk.
The user already uses Live through Hermes with their ChatGPT subscription and wants a responsive
Observer built into CodeAI. The same controls belong on any supported device.
[Arena vision](../docs/vision.md#thesis)

## Current behavior (where the code is)

- **Voice** takes turns recording a clip, running local Whisper, asking the Observer and playing
  back the answer. [observerVoice.ts](../src/features/observer/observerVoice.ts#L61)
- Observer reads home and attached-machine sessions through the Arena feed and can inspect bounded
  recent saved text. [observerService.ts](../src/server/observer/observerService.ts#L74)
- Observer prepares exact follow-ups and run actions, and executes confirmed previews with existing
  stale-target checks and delivery recovery. [useObserver.ts](../src/features/observer/useObserver.ts#L125),
  [observerDelivery.ts](../src/features/observer/observerDelivery.ts#L58),
  [observerActions.ts](../src/features/observer/observerActions.ts#L89)

## Desired behavior

1. **Live voice** in **More → Observer** opens a full-duplex call in a foreground browser with
   WebRTC and microphone permission. A phone, tablet or desktop uses the same flow over localhost
   or paired HTTPS. Before starting, show that OpenAI receives audio and requested session details.
2. Use the serving machine's ChatGPT sign-in through Codex App Server's experimental V3 WebRTC
   protocol. Create a dedicated ephemeral, read-only voice thread. CodeAI handles the finalized
   workspace handoffs. Briefings and exact named follow-ups read the Arena directly. Requests
   that need interpretation or recent saved text use the existing Observer with the signed-in
   Codex account. The newest handoff supersedes pending work and carries the prior spoken request
   as context for a correction. [observerLive.ts](../src/server/observer/observerLive.ts),
   [observerLiveAnswer.ts](../src/server/observer/observerLiveAnswer.ts),
   [Codex App Server](https://learn.chatgpt.com/docs/app-server)
3. Prepare follow-ups and run actions with the existing Observer previews. For short follow-ups,
   suspend the WebRTC sender and mute playback while the device reads back the exact preview and
   local Whisper captures one confirmation. Match the transcribed command to the preview's identity.
   Show confirmation buttons for long previews, missing local speech support and run actions.
   Keep the message ID for delivery reconciliation if the outcome is unknown.
4. Run at most one Live call on the serving process. Limit startup to 20 seconds and a call to
   30 minutes. Recheck device access while the control stream is open. Close the call and release
   media on Stop, navigation, page hide, disconnect or authorization loss. Keep local Voice and
   text available for retries and setup failures.

## Acceptance criteria

- [x] A signed-in Codex Live call starts over WebRTC. Desktop and phone-width Observer browser
      fixtures exercise the same Live controls.
- [x] Briefings and session detail use the home Arena feed. Cached offline status is visible.
- [x] A short follow-up is read back completely and sent once after local confirmation. Session
      action previews require their existing confirmation controls. Late or repeated Live events
      preserve exact-send recovery and cannot confirm a mutation.
- [x] Failed login, busy admission, a stalled media connection and authorization changes release owned resources
      and leave text and local Voice available.
- [ ] Verify on physical devices over paired HTTPS, including interruption and switching networks.
- [ ] Compare response times against Hermes on the same device and workspace.

## How to verify

Use a fake App Server for protocol, actions, authorization and cleanup checks, plus a browser test
for the same desktop and phone-sized Observer UI. On a signed-in host, ask for a briefing, interrupt
a reply, prepare and confirm a follow-up, and reconnect after switching networks. Compare time to
first useful answer and confirmed delivery with the existing voice path and Hermes.

## Verification

Codex CLI 0.172.0 signed in with ChatGPT completed a real WebRTC call using Chrome's synthetic
microphone and an isolated one-session workspace. Live spoke the correct briefing and CodeAI
prepared a follow-up for the correct session. The preview arrived 1.27 seconds after the transcript
handoff in that run. An earlier signed-in probe verified the more general Observer inference path.
The end-to-end speech latency and physical-device acceptance remain open.

All 159 focused unit checks and 23 Chrome Observer journeys passed, including desktop and
phone-width follow-ups, stalled negotiation, superseded previews and screen confirmation when
Whisper is unavailable. TypeScript, the isolated production build and independent review passed.
One earlier run failed the Codex context-usage test. The full Codex runner suite passed on both
the unchanged baseline and the final run.

## Bulgarian follow-up readback

Both voice modes show a follow-up for on-screen confirmation if the request or readback contains
Cyrillic. Live voice retains its call and skips the browser readback and local confirmation clip.
Local Voice pauses after preparing the preview. The displayed draft retains its exact text and
requires on-screen confirmation after switching voice modes or reloading the tab.

All 48 focused unit and route checks, 30 Chrome cases, TypeScript and the isolated production
build passed. The three Chrome regressions failed on the previous build. Voice used fixtures.
