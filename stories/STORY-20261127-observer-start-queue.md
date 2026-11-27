# Story 157 — Start and queue new sessions from Observer

**Status:** Shipped · **Type:** Full-stack · **Depends on:** [Story 135](STORY-20261107-queue-project-sessions.md) and [Story 156](STORY-20261127-live-voice-observer.md)

## Motivation

Ask Observer to start work on a project or queue a task while other work is in progress.

## Current behavior (where the code is)

- Observer interprets requests from text and both voice modes. [observerService.ts](../src/server/observer/observerService.ts#L74), [observerLive.ts](../src/server/observer/observerLive.ts#L84)
- The shared launcher owns editable setup, the start and queue choices, and retry identity. [useSessionLauncher.ts](../src/features/session-launch/useSessionLauncher.ts#L43), [SessionSetupDialog.tsx](../src/features/session-launch/SessionSetupDialog.tsx#L39)

## Desired behavior

Observer can propose starting or queueing a new session in a named project, with a first
instruction. Use an 8 KiB Arena project list that includes projects without sessions. Ask for
clarification when the target or instruction is missing or ambiguous. Confirm the machine and
project against the visible Arena state before opening setup.

Open the existing new-session setup with the project and first instruction filled in, and
emphasize the requested Start or Queue action. The user can edit the setup and confirm on screen.
Preserve a pending edited setup and any submitted retry. Share the existing checkout eligibility,
queue scheduler, and retry identity. A failure to open setup leaves Observer available.

## Acceptance criteria

- [x] Text, Voice, and Live Voice can prepare a new session with a known machine and project.
- [x] For Start and Queue requests, the reviewed setup carries the first message and intended action.
      Session creation and first-message delivery begin on confirmation.
- [x] Unknown or stale targets, edited setup drafts and uncertain retries retain their existing recovery.
- [x] Focused tests, TypeScript, isolated production build and independent review pass.

## How to verify

Exercise a project without any sessions, start a named task, and queue a task for a checkout
with a predecessor. Check that closing setup preserves the draft and launch identity, and that
a second Observer request leaves an edited existing setup available for review.

## Verification

All 74 focused unit checks, 65 distinct Chrome cases, TypeScript and the isolated production
build passed. The new browser cases verify editable setup from each of the three modes, the queue
request after an invalid attachment, and preservation of an existing draft. The queue suite
verified that a queued task survives reload and runs after its predecessor is archived. Desktop
and phone-width setup screenshots were reviewed.

Independent review identified the need to separate attachment errors from submitted retries.
The fix and the new queue regression passed. The browser suite passed 64 cases on its first run.
The provider-switch test asserted copy that had already changed in Story 156. It passed after
the assertion was updated. Voice checks used fixtures. The running app still needs a rebuild
to pick up these changes.
