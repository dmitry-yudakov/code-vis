# Story 130 — Make new-session setup a compact composer

**Status:** Shipped · **Type:** Frontend-only · **Depends on:** [Story 97](STORY-20261007-compose-new-session.md)

## Outcome

Starting a session usually requires only a message, an optional pasted image, and an occasional
switch between Claude and Codex. The desktop launcher previously showed repeated target summaries,
expanded session settings, a separate report section, and an ambiguous Clear setup action.

- Keep the message, attachment chips and a shared-style **+ Attach** menu in one composer surface.
  Files/screenshots and eligible CodeAI reports are reached through that menu; paste/drop and
  preview/remove keep their existing contracts.
- Keep project, provider, mode and model/effort directly available. One initially closed **Settings**
  panel holds machine/repository, checkout/worktree, execution and global instructions.
  Hide the machine selector when the only configured machine is online. Show the project once, with
  multi-machine and non-default execution/worktree context where relevant.
- General setup remembers the machine used to create its last session in browser device
  preferences. An unavailable remembered target remains blocked until explicitly changed.
  Project shortcuts start at their explicit target; the managed CodeAI shortcut stays fixed to home
  and does not replace the general machine preference. Existing provider/model/effort memory stays.
- **×** closes and keeps the memory-only draft. **Discard draft** lives inside Settings, appears
  for edited drafts or recovery/conflicting-target state, and explains that it removes the message,
  evidence and setup choices while keeping any created session. It is disabled during uncertainty.
- During submission, replace the form with compact progress and **Close**. After acceptance, the
  existing launcher closes and announces the session with **Open session**. Failure restores the
  draft, **Retry**, and **Open created session** when one exists.

`SessionSetupDialog.tsx` owns presentation; `useSessionLauncher.ts` continues to own the one draft,
creation/message UUIDs, evidence, frozen recovery and late completion. The server and launch
protocol are unchanged. Closing pending setup never cancels work or allows duplicate creation.
The immersive presentation retains its existing layout and uses the shared launcher.

## Verification

- [x] Desktop and phone composition in light/dark themes, image paste, attachment menu, focus,
      close/reopen, discard and initially hidden settings.
- [x] Successful background/empty launches, compact progress, rejected-message retry in the same
      created session, lost creation recovery and frozen target protection.
- [x] General remembered/offline/removed machine behavior, fixed-home CodeAI and explicit project targets.
- [x] Existing model/effort, instructions, reports, worktrees and MUI dialog browser checks.
- [x] Focused unit checks, TypeScript, isolated production build and independent review.

All 40 focused Vitest checks pass (`devicePreferences`, `sessionLaunch`, `composerMenus`,
`creationReceipt`), along with `npm run lint` and `CODEAI_DIST_DIR=.next-e2e npm run build`.
Across the affected suites and follow-up runs, 89 distinct production-browser cases pass. The final
nine-case run includes the expanded host tests, fixed-home shortcut, compact theme/viewport cases,
progress/retry, global instructions and Arena worktree creation. Both-theme desktop/phone
screenshots were inspected, including expanded settings. Independent read-only reviews found no
remaining production issue.

The wider `same-project empty gear launch focuses once, and title-tab return keeps keyboard focus`
case passes initial launch focus and ArrowLeft, then fails when ArrowRight returns to the created
session and its Instruction textarea receives focus. The same failure was reproduced against the
pre-change `.next` build. Its original assertions remain; conversation-tab focus is unchanged.
One deliberate screenshot-difference self-test remains skipped under the ordinary visual-test
configuration. There is no claim that the complete browser suite passes.

## Project picker follow-up

The project above the message is now a compact dropdown for ordinary launches, including global
New session and project shortcuts. It starts at the entry point's existing target and can change
without opening Settings or losing the message and evidence. Settings no longer repeats the
project control. The CodeAI shortcut keeps its server-prepared self-project fixed; submitted or
uncertain requests retain the existing creation locks. Repository-only, machine, Docker and
worktree context stays visible alongside the selector. Long project names ellipsize within the
available width.

The visible-selector regression was confirmed to fail on the preceding build before the change.
Browser coverage verifies the initial project from a conversation/global launch and a project
shortcut, then changes project and delivers the same message/files to the newly selected
repository on desktop and phone. The existing fixed-home, retry and draft-preservation checks
remain applicable.

The follow-up passes all 12 `sessionLaunch` unit checks, TypeScript, the isolated production build
and 46 focused production-browser cases across compact setup, Arena projects and session setup.
The already recorded tab-return focus case was excluded from this run. Desktop/phone screenshots
in both themes and long-name screenshots were inspected; independent read-only review found no
issues.

The running application has not been rebuilt or restarted for this change. Physical device and
real-provider acceptance are outside these fixture-based checks.

## Visible model picker follow-up — November 13

**Status:** Shipped

Arena's new-session setup should expose the existing model/effort picker beside Provider and
Mode, with Settings initially closed. Use the same launcher state and offered choices so first
messages, empty sessions, remembered preferences and delivery recovery retain their contracts.

- [x] Model/effort is selectable without opening Settings from general and project Arena launches.
- [x] Desktop and phone layouts fit in light/dark themes, with one model picker even when Settings opens.
- [x] Close/reopen preserves the choice; background messages send it, and empty sessions retain it
      in their conversation and across reload.
- [x] Rejected delivery permits model correction; uncertain creation keeps the picker disabled.
- [x] Focused browser/unit checks, TypeScript, isolated build and independent review pass.

Where the code is: `src/features/session-launch/SessionSetupDialog.tsx:126` owns the visible
controls; `src/features/conversation/InstructionComposer.tsx:249` owns the shared `ModelMenu`.
`e2e/compact-session-setup.spec.ts:4` and `e2e/session-setup.spec.ts:485` cover the user journeys.

How to verify: run the compact setup and focused model/recovery browser cases, the existing
`modelMenu`, `sessionLaunch`, `devicePreferences` unit suites, TypeScript and an isolated production
build. Inspect the desktop/phone screenshots in both themes. Do not restart the running app.

The visible-picker regression fails on the preceding production UI and passes on the updated
isolated build. All 32 focused unit checks (`modelMenu`, `sessionLaunch`, `devicePreferences`),
TypeScript, `CODEAI_DIST_DIR=.next-e2e npm run build` and 14 focused production-browser cases pass.
The build needed network access for the existing Google Fonts downloads. Browser verification uses
`CODEAI_DIST_DIR=.next-e2e CODEAI_E2E_PORT=3124 npx playwright test
e2e/compact-session-setup.spec.ts e2e/session-setup.spec.ts e2e/queued-session-setup.spec.ts` with a
focused title filter for compact setup, project changes, progress/recovery, remembered machines,
model selection and Ctrl/Cmd+Enter queueing. Both-theme desktop/phone screenshots were inspected,
including a selected model on phone and expanded Settings. Independent read-only review found no
production issues. No provider execution or launch protocol changed.

The running application has not been rebuilt or restarted; real-provider checks were not run.

## Full-size setup and screenshot drawing — December 1

**Status:** Shipped

Expand a quick-creation draft to write a longer first message. Selecting a screenshot opens the
same full-size draft directly on its drawing canvas. The launcher owns the draft until submission.

- [x] Switching size, opening the canvas and returning to setup preserve the draft and create zero sessions.
- [x] The user can draw on a screenshot, close and reopen setup, and send the marked pixels once.
- [x] Failed preparation retains editable ink. Retrying an unchanged rejected message uses its original session, message ID and image bytes.
- [x] Starting from full-size setup opens the new conversation. Compact launches and queued submissions keep their existing behavior.

The view switch and canvas live in `src/features/session-launch/SessionSetupDialog.tsx:87`.
The launcher prepares marked images before creating the session in
`src/features/session-launch/useSessionLauncher.ts:251`. Verify with the new-session draft journey
in `e2e/images.spec.ts:423`, the inline focus check in `e2e/chat-commands.spec.ts:288`, and the
compact, queued and mobile setup regressions.

Verification passed on the isolated production build with 43 focused unit checks, 21 Chrome
journeys and TypeScript. The new browser case failed on the previous build at the missing expand
button. It now checks the delivered ink color, an untouched second attachment and exact retries.
Desktop and phone screenshots were inspected, and the independent review findings were resolved.

## Require a first message — December 1

**Status:** Implemented and verified

- [x] Starting or queueing from setup requires nonblank message text. Attachments remain editable while waiting for text.
- [x] New chat, continuation and settings-first creation reach a first-message draft before creating a session. Continuations keep their editable recap separate from the required instruction.
- [x] Setup sends the entered message and its attachments, preserves retries, and applies a standalone auto-close command without creating a session.

The shared launcher checks the draft before sending a creation request. The machine API still supports separate creation and message delivery for integrations.

Verification included 173 unit tests, 39 Chrome cases, TypeScript on the staged changes, and an isolated production build. Browser coverage included desktop and phone layouts, foreground focus, zero requests for attachment-only drafts, retained source settings, Docker continuation, and managed worktree retry and restore.

## Open the session workspace — December 4

The setup header opens the new session with the text and attachments in its unsent composer.
Selecting an image also reveals the session canvas with that image ready to mark. The user can
open repository files and use the rest of the workspace before sending. If the creation response
is lost, Retry uses the same creation request and carries the draft into the recovered session.
