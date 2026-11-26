# Story 73 — Move session tabs into the title bar

**Status:** Shipped · **Type:** Frontend-only · **Depends on:** [Story 72](STORY-20260925-layout-frame.md)'s implemented frame.

---

## Motivation

Session selection occupies both a breadcrumb picker and a separate 34px tab row. Moving the tabs
beside project identity gives that height back to the canvas and shows the session title once in
the title bar. This is Q3 of the [development queue](../docs/development-queue.md), following the
[workbench shell epic](EPIC-20260925-workbench-shell.md)'s Main board and presentation-only contract.
It supports the arena's [device views](../docs/vision.md) without changing durable sessions.

## Where the code is

- [AppShell.tsx:1988](../src/features/shell/AppShell.tsx#L1988) mounts `WorkspaceTabs` after the
  project picker, followed by All sessions and the existing new-session form in the title bar.
- [WorkspaceTabs.tsx:13](../src/features/conversation/WorkspaceTabs.tsx#L13) renders ordered tabs,
  live and unread badges, arrow navigation, and one focused-view close button. Its effect at
  [:42](../src/features/conversation/WorkspaceTabs.tsx#L42) reveals the selected tab, and `closeView`
  at [:59](../src/features/conversation/WorkspaceTabs.tsx#L59) shares Delete/button focus restoration.
- [SessionPicker.tsx:112](../src/features/conversation/SessionPicker.tsx#L112) lists all sessions in
  the current project (or loose-session scope) through the native All sessions select, including a
  placeholder when the last view closes, and owns the existing new-session form.
- [globals.css:27](../src/app/globals.css#L27) gives the shell one 48px title bar above its body;
  phone headers keep 78px. The native picker and tabs are styled here, as are Arena's body row and
  the fixed panel and toast insets adjusted for the removed 34px row.
- [useWorkspaceViews.ts](../src/features/shell/useWorkspaceViews.ts) and
  [workspaceViews.ts](../src/features/shell/workspaceViews.ts) own device-only open views and focus;
  [canvas.spec.ts:580](../e2e/canvas.spec.ts#L580) already verifies drafts, cameras, and closing.

## Desired behavior

1. Put open session tabs after the project picker in the title bar. Remove the separate tab row
   across desktop, narrow, welcome, and Arena layouts. Keep the current phone header's two rows.
2. Replace the breadcrumb's displayed session title with a 28px **All sessions** chevron. Reuse the
   native session select and its complete scoped list, including closed views and overflow tabs;
   choosing one opens and focuses that view. Preserve new-session creation beside it.
3. Tabs use the Main board's compact rounded shape. Constrain their width to the title bar's available
   space; clip overflow and scroll the selected tab into view on selection, resize, or title changes.
   All sessions remains available when tabs do not fit. Keep overflow in CSS, without recording a
   separate visible-tab list or changing stored device state.
4. Keep one close button after the tablist, outside its accessibility tree. It closes only the focused
   view and is disabled during a running, queued, or approval-blocked turn. Delete, arrows with wrap,
   and neighbour focus continue to work. Closing the last view returns keyboard focus to All sessions.
5. Preserve run state, approval, queue, and unread badges, device drafts, cameras, and stored layouts.
   Remove the obsolete 34px from phone overlays and toast insets; Arena continues below the header.
6. Use existing theme tokens, accessible names, and tooltips, with an inset keyboard-focus outline
   that stays visible inside the clipped tablist. The default 1440×900 layout must not add
   visible controls: All sessions replaces Session, and the one close and new-session controls remain.

No wire, server, session-store, or browser-storage schema changes.

## Acceptance criteria

- [x] Tabs live in the title bar; the canvas gains 34px, and Arena/welcome still occupy the body row.
- [x] All sessions opens both closed and overflow views in the current scope, without a duplicate
      visible title; new-session creation still works.
- [x] Selection remains visible through overflow, resize, and title changes; long titles cannot push
      project identity, All sessions, or layout icons out of the header, including at 390px.
- [x] Arrow navigation wraps; Delete and the single close button preserve neighbour focus and cannot
      close live views; closing the last view focuses All sessions and leaves history recoverable.
- [x] Drafts, cameras, stored layouts, and live/unread tab indicators retain their existing behavior.
- [x] Both themes match the design's title-bar arrangement, use theme tokens, and keep the visible
      control count at or below the pre-change count at 1440×900.
- [x] TypeScript, focused unit and production-browser checks, and an independent review pass.

## Out of scope

- Status bar (Story 74), Arena in the side panel (75), flat panes/floating canvas bar (76), and phone
  bottom bar (77). The current activity bar and canvas toolbar remain.
- Provider badges or new provider behavior, tab reordering, cross-project tabs, and session deletion.
- Physical Quest acceptance and Q2's real-data/provider verification. The immersive workspace keeps
  its existing session controls.

## November 16 follow-up — flexible tabs and project archive

**Status:** Shipped

The header truncates even a single session to 180px and scrolls tabs before using the available
space. Let each open tab grow to 360px and shrink to 120px before scrolling; when the entire
viewport is narrower than 120px, one tab fits that viewport. Keep the selected tab visible,
All sessions accessible, and existing keyboard, archive, draft and saved-layout behavior.

Add a compact archive icon beside All sessions. Its popover lists only the selected machine's
current project archives (including No project), newest archive first, with archive dates and
Restore actions. Restore uses the existing revisioned route and returns that conversation to
the bench immediately. Pending restores cannot be duplicated, offline restores are disabled,
and failures keep the archive available for retry. A delayed restore must not navigate away
from a newer destination. Arena's separate Restore behavior stays unchanged.

Where the code is: `src/features/conversation/WorkspaceTabs.tsx:109` owns tab sizing;
`src/features/conversation/SessionPicker.tsx:145` owns header session controls;
`src/features/shell/AppShell.tsx:2305` owns restoration and archive revision reconciliation;
`src/features/shell/AppShell.tsx:2766` mounts those controls. The existing Arena subscription
supplies project archives and refresh errors; no new store, endpoint or persistence schema.
This extends the arena's device workspace in [vision.md](../docs/vision.md#sequence).

- [x] Sparse tabs are wider; more tabs shrink to fit before scrolling, with selected tabs visible
      through selection, closing, title/count changes and resizing, including 390px phones.
- [x] The compact archive control lists only this project/machine's archives in archive order,
      exposes empty/offline/refresh failure states, and supports keyboard access.
- [x] Restore opens the complete conversation immediately and retains its draft through reload;
      failed and pending requests are safe to retry and late results respect newer navigation.
- [x] Focused unit/browser checks, TypeScript, isolated build, both-theme desktop/phone screenshot
      inspection and independent review pass. The running application is not restarted.

Verification: extend `e2e/title-bar-tabs.spec.ts` for responsive geometry, project-scoped archives,
real Restore/failure/retry, pending guards and navigation races. Run it with existing focused
workspace-tab/view/archive unit checks and Arena Restore/browser regressions; inspect both themes
at desktop/phone widths and review the diff independently. Record actual results below.

Verification: the new sizing and archive-control regressions both fail against the preceding
`.next-e2e/restore-session` build (176px lone tab and missing archive control). All **162 focused
unit checks** pass across `workspaceTabs`, `workspaceViews`, `conversationArchive`, `panelLayout`,
`arenaModel`, `arenaSubscription`, `sessionRoutes`, `autoArchiveSessions` and `agentSessionArchive`.
Archive scheduler fixtures require `CODEAI_MAX_CONCURRENT_RUNS=2`; the inherited local setting
otherwise makes one queued-run assertion fail, as already recorded in Story 39.

All **23 production-browser cases** pass in `title-bar-tabs` and `arena-archive`. They cover sparse
and six-tab sizing, crowded scrolling and keyboard focus, all project/machine and No project
archive filters, newest-first dates, offline protection, failed refresh/retry, real storage-backed
Restore/retry, retained drafts after reload, duplicate request guards, and late Restore preserving
a newer conversation and composer focus. First ArrowDown focuses the first cached archive;
when the opening refresh delivers a new row later, another ArrowDown reaches it.

Three old empty-view assertions now expect Story 141's Files workspace. The old 32-control limit
already failed on the preceding build with 35; its updated 36 limit accounts for the one archive
control. TypeScript, the normal isolated production build into `.next-e2e/flexible-tabs`,
`git diff --check`, light/dark desktop/phone screenshot inspection and independent read-only review
pass. Generated test-build additions to `tsconfig.json` were removed. Browser checks use fake
providers; real attached executors and physical devices were not exercised. The running
application has not been rebuilt or restarted.

## November 20 follow-up — active tabs and one archive chevron

**Status:** Shipped

Show every active session in the selected project/machine as a tab, including sessions whose
device view was closed or has never been opened. Keep view closing separate from archiving:
Delete and `/close` retain their navigation/draft behavior, and the active session remains
available as a tab. Replace All sessions and the separate archive icon with one large downward
chevron labelled Archived sessions. Remove the header's slash separators, enlarge the project
chevron, and reserve status dots for live work. Desktop overflow has scroll arrows; phones keep
room for titles and archive actions through horizontal touch scrolling and keyboard navigation.
Tabs retain their displayed order as conversations load and new sessions append. Keyboard focus
stays on the selected tab when its composer mounts; explicit setup/launch focus requests still
work. This refines the [arena's device workspace](../docs/vision.md) without changing saved records.

Where the code is: `src/features/conversation/WorkspaceTabs.tsx:23` owns tab rendering and focus;
`SessionPicker.tsx:150` owns header actions; `SessionArchivePicker.tsx:41` owns archive recovery;
`src/features/projects/ProjectPicker.tsx:31` owns the project trigger;
`src/features/shell/AppShell.tsx:225` supplies scoped summaries and mounts the header;
`src/app/globals.css:29` owns header spacing.

- [x] Every active scoped session appears as a tab on initial load, after view closing/reload,
      and after subscription updates; unrelated projects/machines and archives stay excluded.
- [x] One accessible archive chevron replaces both old session menus; existing scoped Restore,
      offline/error retry, pending guards, drafts and late-navigation protection still work.
- [x] No slash separators; larger matching project/archive chevrons; idle dots removed.
      Crowded tabs remain reachable with desktop scroll controls and phone keyboard/touch scrolling.
- [x] Focused unit/browser checks, TypeScript, isolated build, light/dark desktop/phone screenshot
      inspection and independent review pass. Do not restart the running application.

Verification: **114 focused unit checks** pass across workspace tabs/views/locations, conversation
archive, Arena subscriptions, pane layout and composer menus. **77 distinct production-browser
cases** pass across title-bar tabs, conversation URLs, incremental loading, New chat, chat commands
and Arena archives; the final responsive/scroll-control refinements pass all **19 title-bar cases**
again on `.next-e2e/active-session-tabs-phone`. Coverage includes unvisited/closed active tabs,
stable ordering, scoped subscription additions without transcript reads, status badges, overflow
selection, disabled-arrow keyboard access, Restore/retry/pending guards, drafts and delayed focus
ownership. The new visibility/neighbor/focus regressions failed before their fixes.

TypeScript, isolated production build, whitespace checks, light/dark desktop/phone screenshot
inspection and independent review pass. Review findings about native scroll controls, visible
archive neighbors, composer autofocus and hidden disabled arrows are addressed. Generated test-build
entries in `tsconfig.json` are removed. Test providers are fake; the running app is not restarted.

Two wider checks remain outside this follow-up's passing set. The external-archive URL journey
still expects an unavailable view while existing reconciliation selects a surviving conversation;
the original test fails identically on the preceding `.next-e2e/incremental` build. The broader
canvas multi-view reload journey reaches the correct saved session/order but remains at Loading
canvas while waiting for its restored sketch. Its original preceding-build test fails earlier on
the recovered run's working class, including with empty test data, so that comparison does not
establish the canvas-loading failure's cause. No canvas-loading or saved canvas-state code changes
are included here. These gaps do not count as passing verification.

## November 21 follow-up — mobile session selector

**Status:** Shipped

At the existing compact layout threshold, hide the CodeAI navigation logo in the session/project
header and replace the tab strip and archive chevron with one Session dropdown. Its value is the
current session title; its menu lists scoped active sessions, live/unread details and the existing
project archive with Restore. Keep the project picker and New session button. Desktop tabs and
their archive controls retain their behavior; compact headers have no tab ×.

Move compact Enter VR and its failure feedback to More → Machine settings → Virtual reality.
The boundary and renderer stay mounted while entry controls appear inside settings, preserving
preparation, user activation, retry and resource cleanup. Successful entry closes settings.
Header navigation keeps keyboard focus at intermediate compact widths as well as phone widths.
Crossing the compact breakpoint closes the session menu so its anchor remains attached.

The implementation reuses `SessionArchivePicker`, the existing session/restore handlers and
`ImmersiveBoundary`; no server, persistence or provider behavior changes. The immersive browser
fixture now matches the recent-session query used by the existing incremental loader.

Verification covers switching and reload with independent drafts, real archive/Restore, active
selection and keyboard focus, scoped/offline/failed archive refresh recovery, an open menu across
resize, both themes at 320/390/700px and desktop, and settings VR entry/denial/retry/exit, unsupported
VR and renderer failure. The new mobile-header regression fails against `.next-e2e/brand-logo`,
and the resize regression fails before the picker-key fix.

All **93 focused unit checks**, **27 production-browser cases** (21 header and six VR cases),
TypeScript, isolated production build into `.next-e2e/mobile-session-header`, whitespace checks,
both-theme desktop/phone screenshot inspection and independent review pass. Pending Restore
remains guarded across both layout changes; success closes the current menu and delayed completion
preserves newer navigation and composer focus. Its guard regression failed before the final fix.
Escape with Enter VR and Dismiss VR notice explicitly focused passes without additional handlers.
Generated build paths were removed from `tsconfig.json`.

The broader existing VR entry tests from Arena and Inbox fail before entry while expecting a
focused conversation to be persisted on those routes. Both fail at the identical assertion on
the preceding `.next-e2e/brand-logo` build with the same fixture correction. They are outside the
passing set. Physical phone/headset acceptance is not claimed; the running app is not restarted.

## November 26 follow-up — installed Chrome title bar

**Status:** Shipped

The installed Chrome app adds a separate title bar above CodeAI's project and session header.
Use the space beside Chrome's window buttons for the existing CodeAI header when it fits.

### Where the code is

- [manifest.webmanifest:7](../src/app/manifest.webmanifest#L7) sets the installed display mode.
- [AppShell.tsx:3091](../src/features/shell/AppShell.tsx#L3091) renders the project and session header.
- [globals.css:22](../src/app/globals.css#L22) sizes the header and the workspace grid.
- [DesktopThemeProvider.tsx:12](../src/features/shell/DesktopThemeProvider.tsx#L12) reads Chrome's
  available title-bar width and applies the current theme to the native controls.

### Acceptance criteria

- [x] An installed Chrome window with room for the header shows the existing project, session,
  and layout controls beside the system buttons. Empty header space moves the window.
- [x] Narrow installed windows keep the controls usable below the system buttons. Resizing,
  changing themes, and opening a menu keep tabs and header controls usable.
- [x] The regular browser, phone, and standalone fallback keep their existing header. Paired
  origins serve the overlay opt-in with the same manifest identity and fallback.
- [x] Verify the production build in an installed Chrome window and run focused browser checks.

An isolated production build passed TypeScript and 42 Chrome cases. The manifest and resize
regressions failed against the unchanged build. In an installed Linux Chrome window, eight widths
in light and dark verified native dragging, project search and tab clicks, and the narrow fallback.
The queue review stayed below the window controls, and the wide and narrow screenshots were
inspected in both themes. Independent review passed. macOS and Windows windows were outside this
verification. The unchanged build reproduces the Classic palette test's `#fff` serialization
failure. The unit suite passed 84 checks and reported the same 11 CSS color literals as `HEAD`.

## How to verify

1. Run `npm run lint` and the focused workspace-tab, workspace-view, panel-layout, and token unit tests.
2. Build into `.next-e2e` and run the title-bar browser checks plus existing workspace, concurrency,
   responsive panel, theme, Arena, new-chat, and auto-archive checks against fake providers.
3. At 1440×900 in each theme, inspect the header and measure visible controls against the same fixture
   before this story. Confirm the canvas starts at 48px instead of 82px and compare Main/ArenaDark.
4. Open enough long-named sessions to overflow at 1000px and 390px. Use All sessions and arrows to
   reach hidden views, resize, close via Delete and the button, then reopen from All sessions.
5. Start an approval-blocked turn and verify its tab badge and disabled close control. Switch away,
   return and cancel. Reload with a draft and hidden-canvas layout and confirm both restore.
6. Review with a subagent, address concrete findings, and record evidence here and in Q3.

## Verification record — October 3, 2026

- The three new production-browser checks failed against the pre-story build on missing title-bar
  placement and All sessions. On the implementation they cover both themes, the 34px gain, native
  keyboard selection, overflow and resize at 1000px/390px, arrows with wrap, Delete/button neighbour
  focus, last-view focus, reopening, stored draft/layout restoration, and approval-blocked views.
- The same one-session fixture at 1440×900 has **27 visible controls before and after**. The canvas
  body moves from y=82px to y=48px, reaching 852px high. Light/dark and phone screenshots were inspected.
- `npm run lint` and the production build into `.next-e2e` pass. The build needed network access for
  the existing Google fonts. The 53 focused unit checks pass. The full offline suite had 103 of 106
  suites pass inside the sandbox; its three filesystem-fixture suites (`dockerCustomizations`,
  `dockerRuntime`, `globalInstructions`) then passed outside it, covering **106 files / 993 tests**
  altogether. No provider credentials were used.
- The broader production-browser run passed **43 of 46 existing journeys**, including workspace
  drafts/cameras, background turns and approvals, Arena navigation, responsive panels, themes, toasts,
  new chat, auto-archive, checkpoints, Native security, and Docker continuation/creation. The final
  **three Story 73 checks pass**, including the review's focus-ring regression: **46 passed checks
  altogether**. Its focus-ring assertion failed against the pre-fix build and passed after rebuilding.
- **Environment gap:** three additional spatial/VR journeys encountered Chrome's GPU WebGL
  context-creation failure (`BindToCurrentSequence`). A temporary Playwright config tried both
  SwiftShader ANGLE backends, but Chrome still supplied no usable WebGL context. Those three checks
  remain unverified here; the default browser configuration and spatial/VR application code are
  unchanged. They are outside this story's desktop acceptance and do not close any Quest criterion.
- The review subagent found one P2 accessibility issue: the global focus ring was clipped at narrow
  tab widths. Tabs now inset their outline; the overflow browser check measures that the whole
  keyboard-focus ring fits within the tablist. The reviewer confirmed the fix and reported **no
  remaining findings**; the rebuilt Story 73 browser checks then passed.
- A fresh review requested after completion found a second P2: the native select's opaque hover
  and focus fill covered the All sessions chevron. The noninteractive glyph now paints above that
  fill while clicks still reach the select. A rendered-pixel regression hides the glyph without
  changing geometry and compares screenshots, on hover and keyboard focus in both themes. It
  failed against the old build and passed after the fix; TypeScript, production rebuild, and all
  three Story 73 browser checks passed again. This reviewer also independently passed 41 focused
  unit checks and confirmed **no remaining findings**. The three unavailable spatial/VR journeys
  still leave shared panel/toast geometry on those surfaces unverified on this machine.
