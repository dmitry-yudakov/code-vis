# CodeAI

A local-first Next.js application for working on a trusted repository through a persistent
local-agent conversation and a Mermaid canvas. The repository root is the Next.js 16 server and
workspace UI. The optional Electron client under `desktop/` has its own npm package and opens that
same workspace.

Before changing behavior across modules, read the [architecture principles](docs/architecture.md#development-principles).
Trace the affected path and relevant prior fixes; preserve their behavioral contracts in acceptance
criteria and regression tests. Scale verification to the change, including successful delivery and
recovery where affected.

## UI design principles

Prefer a concise, functional UI that makes the next action clear. Avoid walls of text in routine flows.

- Use MUI for ordinary desktop controls and panel chrome. The shared theme is
  `src/features/shell/desktopTheme.ts`; appearance has one owner above the device gate. Reuse MUI
  components and variants before adding feature-specific styles or wrappers. Custom pane geometry,
  canvas/SVG/ink, thumbnails, Markdown/code/diffs, hidden file inputs, and Three.js/VR rendering
  remain specialized content.

- Resolve confusion through controls, placement, grouping, and feedback before adding explanation.
- Put status cues on the control that leads to the relevant action: an update dot on **Machine
  settings**, for example, with update details inside settings.
- Use short labels and direct actions. Reveal secondary detail on demand in tooltips, expandable
  sections, or detail views.
- Keep essential consequences and error recovery visible and concise. Give icons and status cues
  accessible names or descriptions; do not rely on color alone.

## Now

Updated 2026-12-03. When a story ships, change the line that names it; each story file keeps its own
`Status:`, so nothing here duplicates it.

- **Development queue:** [docs/development-queue.md](docs/development-queue.md) — ordered work for
  agent sessions, with stable item IDs, completion criteria, and source stories. Use it when asked
  for the next ready item.
- **Shipped:** [Story 160](stories/STORY-20261201-archive-projects.md) — archive a project from Arena
  or the workspace picker and restore it from Arena’s Archived tab with its conversations and repositories.
- **Shipped:** [Story 159](stories/STORY-20261201-session-worktree-handoff.md) — **Use worktree…**
  switches the open session’s Files, Changes and Git actions. Local writing agents can request the
  same switch. Arena shows why a worktree is unavailable and lets you close and reopen its tile
  on this device while keeping its sessions accessible under the project. Its three-dot menu
  also renames the worktree across devices.
- **Shipped:** [Story 158](stories/STORY-20261128-bench-sessions.md) — the three-dot menu beside the
  conversation title offers Bench, Archive and Export. Resume benched work from the open project’s
  header or its Arena listing to reopen the same conversation with its device-local draft.
- **In flight:** [Story 155](stories/STORY-20261126-electron-desktop-client.md) — a Forge desktop
  client connects to an existing server and puts native window controls in CodeAI’s header.
  The November 27 follow-up restores the connection form after a stalled load and adds Cancel.
  Version 0.1.2 matches the Ubuntu launcher icon on Wayland and X11.
  Native macOS and Windows installation checks remain pending.
- **Shipped:** [Story 154](stories/STORY-20261123-activity-log.md) — **More → Activity log** shows
  recent activity on the serving machine. It covers MCP grant calls and outcomes, session and
  message acceptance, both automatic archive policies, and main project, run and Git actions.
  The log stores metadata in two rotating 1 MiB segments. Focused tests, MCP SDK runtime journeys,
  TypeScript, isolated build, six Chrome cases, both-theme desktop/phone screenshot inspection and
  independent review passed. The running application still needs a rebuild.
- **Shipped:** [Story 41 follow-up](stories/STORY-20260904-authenticated-devices.md) — personal-device
  pairing uses eight letters as `ABCD-EFGH`, with legacy-code compatibility and existing expiry,
  single-use and five-guess limits. All 29 focused unit checks, four production-browser journeys,
  TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent review
  pass. The running application has not been rebuilt or restarted.
- **Shipped:** [Story 152](stories/STORY-20261120-incremental-session-loading.md) — conversations
  open from compact summaries and recent messages, with older history, saved message details and
  canvases loaded on demand. Drafts, approvals, export and deferred canvas/spatial state are
  preserved. All 125 focused unit checks, 49 distinct production-browser cases, TypeScript,
  isolated build, both-theme desktop/phone screenshot inspection and independent review pass;
  four unchanged-head browser failures and one existing full-suite font assertion are recorded in
  the story. A throttled phone-width journey transfers 60 KB of recent JSON instead of 326 KB for
  the complete fixture, using one session read. The November 21 follow-up removes the details
  button. Clipped visible messages fill in automatically, and their own controls load attachments
  and saved tool output. All 103 focused unit checks, 24 production-browser cases, TypeScript,
  isolated build, both-theme desktop/phone screenshot inspection and independent review pass.
  The running application has not been rebuilt or restarted.
- **In flight:** [Story 151](stories/STORY-20261120-mcp-external-observer.md) — scoped MCP project/session
  reads, session creation/archiving, participant additions and addressed sends through a stdio adapter,
  with an external monitoring example. Focused tests, SDK runtime journeys, TypeScript, isolated build
  and independent review pass; real external-model-host acceptance remains pending permission.
  The running application has not been rebuilt or restarted.
- **Shipped:** [Story 150](stories/STORY-20261118-participant-controls.md) — Session agents separates
  recipients, message drafts and participant creation; desktop setup uses Claude/Codex chips and
  remembers provider/role choices. Focused units, TypeScript, isolated build, production-browser
  journeys, both-theme desktop/phone screenshot inspection and independent review pass. Wider
  existing failures are recorded in the story. The running application has not been rebuilt or restarted.
- **Shipped:** [Story 149](stories/STORY-20261118-restart-session-continuity.md) — Build & restart
  suspends active and queued work, retains it through failed builds, and continues it on startup
  with original evidence, saved progress and fresh Undo baselines that preserve console repairs.
  Verification: 2,297 unit checks, 15 production-browser cases, TypeScript, isolated build,
  light/dark desktop/phone screenshot inspection, real Claude/Codex read-only suspension probes
  and independent review pass; one unchanged Google-font assertion is recorded in the story.
  The November 18 follow-up fixes restored queue dependency cycles and autoclose skipped by shortened
  activity history; 213 focused unit checks, five production-browser journeys, TypeScript, isolated
  build and independent review pass.
  The durable-queue follow-up saves waiting requests at acceptance and restores them through ordinary
  process restarts without blocking builds; 209 focused unit checks, 34 production-browser cases,
  TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent review pass.
  Wider-suite limits are recorded in the story.
  The December 3 follow-up starts the confirmed restart with Enter, updates the dialog clock every
  second and lets the user cancel during preparation. Paused turns resume on the current release.
  The running application has not been rebuilt or restarted.
- **Shipped:** [Story 148](stories/STORY-20261118-observer-session-actions.md) — Observer acts as
  the user's assistant across sessions, with editable follow-ups, exact approval/denial previews,
  run cancellation, queued corrections and the existing home Build & restart flow. All 228 focused
  unit checks, 25 production-browser cases, TypeScript, isolated build, both-theme desktop/phone
  screenshot inspection and independent review pass; a transient provider-test failure is recorded
  in the story. The running application has not been rebuilt or restarted.
- **In flight:** [Story 147](stories/STORY-20261117-global-observer.md) — Deputy opens from the desktop
  dock above Arena or from More on phones. Raised hands open exact approval previews. Local and Live
  calls support separate input and output mute controls and captions. Focused units, production-browser journeys,
  both-theme desktop/phone screenshot inspection, isolated build, TypeScript and independent review
  pass. Physical phone and live audio acceptance remain pending.
- **Shipped:** [Story 146](stories/STORY-20261117-chat-commands.md) — `/` opens keyboard-selectable
  chat commands for `/autoclose` (on by default), `/new`, `/archive` and `/close`.
  Archiving the project's final active conversation opens inline setup with focus, preserving
  retries, Undo and navigation ownership. All 162 focused unit checks, 88 distinct production-browser
  cases, TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent
  review pass. Three unchanged-head focus failures are recorded in the story.
  The November 21 follow-up supports the same commands in Arena quick reply and `/autoclose`
  anywhere in a message, with caret completion, save-before-send, retained evidence and exact retries.
  All 107 focused unit checks, 70 distinct production-browser cases, TypeScript, isolated build,
  both-theme desktop/phone screenshot inspection and independent review pass.
  The running application has not been rebuilt or restarted.
- **Shipped:** [Story 145](stories/STORY-20261117-attach-project-repository.md) — projects created
  without repositories can attach and manage them from Files or Changes, with persistent bindings,
  new-session inheritance, save retry and conflict recovery. All 97 focused unit checks, 46
  production-browser cases, TypeScript, isolated build, both-theme desktop/phone screenshot
  inspection and independent review pass. The running application has not been rebuilt or restarted.
- **Shipped:** [Story 144](stories/STORY-20261116-active-file-context.md) — the conversation composer
  follows the active file/diff with a removable reference, carrying project files into new file
  workspaces and preserving exact sends, retries and independent views. Contents stay out of the
  prompt; the agent can read them when relevant. All 191 focused unit checks, 40 production-browser cases, TypeScript,
  isolated build, light/dark desktop/phone screenshot inspection and independent review pass.
  One existing full-suite Google-font assertion is recorded in the story. Selected text is deferred;
  the running application has not been rebuilt or restarted.
- **Shipped:** [Story 143](stories/STORY-20261116-workspace-shortcuts.md) — Shift+Esc maximizes/
  restores the active pane, and Ctrl/Cmd+P opens fuzzy project file search with keyboard selection,
  retained tabs/drafts, retry and attached-machine routing. All 112 focused unit checks,
  48 distinct production-browser cases, TypeScript, isolated build, both-theme desktop/phone
  screenshot inspection and independent review pass. The November 21 follow-up adds Ctrl/Cmd+J
  to open Arena from a session, with browser Back restoring the draft. Verified in desktop Chrome
  on Linux with a native keystroke. The November 22 follow-up adds Ctrl/Cmd+K for the project
  picker in sessions and Arena, including projects on attached machines from Arena. The November 23
  follow-up focuses fuzzy project search and adds Ctrl/Cmd+Shift+Enter for New session in the
  current project. All 63 focused unit checks, 76 browser cases, TypeScript, the isolated build,
  light and dark screenshot inspection, and independent review pass.
  The running app has not been rebuilt or restarted.
- **Shipped:** [Story 142](stories/STORY-20261116-git-stage-commit-details.md) — Changes stages/
  unstages files individually or in bulk and commits the reviewed index with retained drafts;
  History expands full commit metadata, changed files and committed patches. One status snapshot
  supplies the file list and staged comparison token, with shared checkout-family mutation guards.
  All 256 focused unit checks, 53 distinct production-browser cases, TypeScript, isolated build,
  both-theme desktop/phone screenshot inspection and independent review pass.
  The running application has not been rebuilt or restarted.
- **Shipped:** [Story 141](stories/STORY-20261115-project-workspace.md) — aligned Arena project
  headers; project titles open Files, Changes and New session even without conversations, while
  the logo itself edits its image with no duplicate right-side control.
  Files fill the available workspace, with independent project/session pane state. All 106 focused
  unit checks, 67 distinct production-browser cases, TypeScript, isolated build, both-theme
  desktop/phone screenshot inspection and independent review pass. The November 16 follow-up restores
  each workspace's tabs and full-screen document after Arena/project navigation; 85 focused unit
  checks, 30 production-browser cases, TypeScript, isolated build, both-theme desktop/phone screenshot
  inspection and independent review pass. Two pre-existing phone session
  toolbar overflow assertions are recorded in the story. The November 18 header follow-up replaces
  per-project counts with current repository branches and subtly rounds project logos; 114 focused
  unit checks, eight final header-browser cases, TypeScript, isolated build, both-theme screenshot
  inspection and independent review pass. The same two phone overflow assertions reproduce on the
  preceding build. The running app has not been rebuilt or restarted.
- **Shipped:** [Story 140](stories/STORY-20261115-tabbed-file-pane.md) — repository files, chat
  file links and Changes open in a separate tabbed File view beside the browser, canvas and chat,
  with retained reading positions, independent toggles/resizing and maximize with navigation.
  All 120 focused unit checks, 67 distinct production-browser cases, TypeScript, isolated build,
  both-theme desktop/phone screenshot inspection and independent review pass.
  The November 17 follow-up opens file/diff views at 35% with both companion panels or 50% with
  one, within responsive pane minimums, and preserves manual resizing between tabs. All 75 focused
  unit checks, 69 distinct production-browser cases, TypeScript, isolated build, both-theme
  desktop/phone screenshot inspection and independent review pass.
  The running application has not been rebuilt or restarted.
- **Shipped:** [Story 139](stories/STORY-20261115-offline-production-build.md) — the normal production
  build works offline with bundled fonts and valid required-request route signatures. TypeScript,
  46 focused unit tests, four production-browser font checks, light/dark desktop/phone screenshot
  inspection and independent review pass. The running application has not been rebuilt or restarted.
- **Shipped:** [Story 39 follow-up](stories/STORY-20260903-archive-sessions.md) — Arena archives
  show the latest 40 by closing date, newest first across projects/machines, grouped by local day,
  with Show older sessions and preserved Restore. All 69 focused unit tests, ten production-browser
  cases, source TypeScript, isolated build, both-theme desktop/phone screenshot inspection and review
  pass. The November 16 follow-up fixes reopening restored conversations at Restore's exact revision;
  107 focused unit tests, 11 distinct production-browser checks, TypeScript, isolated build and
  independent review pass. The running
  application has not been rebuilt or restarted.
- **Shipped:** [Story 138](stories/STORY-20261112-agent-session-archive.md) — opt each session into
  a separate, tool-free completion check that can archive it and release queued work, with revocation,
  status feedback and Restore. All 2,140 unit tests, 41 production-browser cases, TypeScript, isolated
  build, both-theme desktop/phone screenshot inspection and independent review pass. The November 13
  follow-up reveals the checkbox inline after a horizontal three-dot button beside the composer's
  model selector, wrapping within the input on phones; 55 focused unit checks, 14 production-browser cases, TypeScript, isolated build,
  both-theme desktop/phone screenshot inspection and independent review pass. The November 14
  follow-up removes the manual Check completion/Retry check action and its API while preserving
  automatic checks; 90 focused unit checks, 14 distinct production-browser cases, source TypeScript,
  isolated build, both-theme desktop/phone screenshot inspection and independent review pass.
  The November 16 follow-up adds `/autoclose` (`on`/`off`) in the chat input, including during
  replies, with retained drafts/attachments and save recovery. All 109 focused unit checks,
  50 production-browser cases, TypeScript, isolated build, both-theme desktop/phone screenshot
  inspection and independent review pass.
  Real-provider decisions remain unverified; the running app has not been rebuilt or restarted.
- **Shipped:** [Story 137](stories/STORY-20261111-switch-repository-branches.md) — click the
  Repository branch name to search and switch existing local branches, with checkout locks,
  preserved local work, retry feedback and refreshed review/history. All 258 focused unit checks,
  37 production-browser cases, TypeScript, isolated build, both-theme desktop/phone screenshot
  inspection and independent review pass. The running app has not been rebuilt or restarted.
- **Shipped:** [Story 136](stories/STORY-20261109-project-logos.md) — browse repository images with
  a preview to edit project logos in Arena,
  the project picker and open project/session headers. All 106 focused unit checks, 28 production-browser
  cases, source TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent
  review pass.
  The running app has not been rebuilt or restarted.
- **In flight:** [Story 47](stories/STORY-20260905-vr-conversation-input.md) — local voice
  dictation/correction and shared conversation/agent controls are implemented in the
  [immersive workspace epic](stories/EPIC-20260905-immersive-workspace.md).
  Physical Quest 3S acceptance remains pending for Stories 44–47.
- **Also in flight:** [Story 48](stories/STORY-20260905-vr-session-permissions.md) — session creation
  and active-session permissions in VR; physical Quest 3S acceptance remains pending.
- **Also in flight:** [Story 49](stories/STORY-20260905-vr-review-and-annotations.md) — automated
  repository review, diagram comparison, annotations, and marked attachments are implemented;
  physical Quest 3S acceptance remains pending.
- **Also in flight:** [Story 54](stories/STORY-20260917-vr-quest-visual-design.md) — the Quest-like
  visual system is implemented; screenshot review, performance baseline, and physical Quest 3S
  checks remain pending.
- **Also in flight:** [Story 50](stories/STORY-20260905-vr-spatial-diagrams.md) — parser-backed
  spatial Mermaid diagrams support common styling, shapes, connectors and nested groups, with
  automated 30/45 plus 100/150 checks; physical Quest
  3S readability, comfort, and performance acceptance remain pending.
- **Shipped:** [Story 51](stories/STORY-20260905-vr-workspace-acceptance.md) — the user accepted the
  controller-and-voice Quest 3S work journey on September 20, 2026.
- **Also in flight:** [Story 52](stories/STORY-20260905-vr-arena-inbox.md) — the immersive Arena,
  Inbox, cross-session permission return, and bounded automated checks are implemented; its own
  Quest 3S multi-session run remains pending.
- **Latest fix:** [Story 53](stories/STORY-20260910-vr-session-resilience.md) — preserve VR through
  controller/visibility interruptions and retain device-local exit diagnostics.
- **Also in flight:** [Story 56](stories/STORY-20260919-vr-report-from-headset.md) — reporting from
  inside the headset reaches the paired home machine without a cable, after a three-second
  aim-before-capture countdown; the Quest 3S run remains pending.
- **Also in flight:** [Story 57, optional local Docker execution](stories/STORY-20260908-local-docker-execution.md);
  release verification against a real daemon remains pending. Its follow-ups, Stories 58 and 59
  (Arena enablement, [shared provider login](stories/STORY-20260909-docker-session-friction.md)), are shipped.
- **Also in flight:** [Story 61](stories/STORY-20260920-spacial-merge-review-fixes.md) — repairs the
  defects left by merging Docker execution into the VR branch: Docker turns were rejected outright,
  and the VR permission review could hide the command being approved.
- **Also in flight:** [Story 62](stories/STORY-20260920-simplify-flat-shell.md) — shows less of the flat
  shell at once: one header menu, a conversation column beside a single side panel, an Arena list
  ordered by attention, and canvas history with thumbnails. It ships one part per commit.
- **Also in flight:** [Story 63](stories/STORY-20260921-report-evidence-in-conversation.md) — headset
  reports become attachable conversation evidence in CodeAI's own project, flat and in VR;
  implemented with automated checks, and the Quest 3S run remains pending.
- **Also in flight:** [Story 64](stories/STORY-20260921-managed-self-rebuild.md) — `npm run start:managed`
  builds CodeAI's own checkout into a spare slot on request, swaps to it once it reports ready, rolls
  back otherwise, and returns to the previous release on `kill -USR2`; verified offline and with a real
  build, restart, rollback, and `kill -USR2` on this machine. The November 7 follow-up offers restart
  from any chat or Arena and keeps progress/recovery in a blocking desktop modal; the Quest 3S run
  remains pending.
- **Also in flight:** [Story 66](stories/STORY-20260922-select-model-and-effort.md) — choose the
  model and effort for an agent's next turn from the executing machine's own list; implemented with
  offline checks, and the real-provider verification remains pending.
- **Also in flight:** [Story 67](stories/STORY-20260923-docker-provider-upgrade.md) — update one
  provider's Docker CLI from Arena or `npm run docker:upgrade` after offline checks, roll back, and
  offer Docker Codex its worker's own models; verified against a real daemon, and signed-in turns
  on the owner's installation remain pending.
- **Also in flight:** [Story 68](stories/STORY-20260924-personal-git-ignore.md) — CodeAI's Git
  views honor the user's personal Git ignore file (`~/.config/git/ignore`), on host Git and in the
  Docker helper alike; verified against a real helper, and a check in the running app remains pending.
- **Also in flight:** [Story 69](stories/STORY-20260924-archive-from-conversation.md) — archive the
  open conversation from inside it: desktop Arena, Inbox, and More archive with one click and Undo;
  VR Session tools → Archive session brings the Arena forward. Automated checks pass; the Quest 3S
  run remains pending.
- **Also in flight:** [Story 70](stories/STORY-20260924-remember-turn-choices.md) — this device
  remembers the last mode, new-session provider, and each provider's model and effort, and new
  sessions and agents start there; implemented with automated checks, and a check in the running app
  remains pending.
- **Also in flight:** [Story 71](stories/STORY-20260925-compact-composer.md) — one mode picker, a
  `+` attach menu, and an execution line under the composer, the first story of the
  [workbench shell epic](stories/EPIC-20260925-workbench-shell.md), whose design lives in
  `docs/design/workbench-shell/`; implemented with automated checks, and a check in the running app
  remains pending.
- **Also in flight:** [Story 72](stories/STORY-20260925-layout-frame.md) — an activity bar for the
  side panel's views, the Arena, the Inbox, and More, plus Canvas and Conversation layout icons, and
  a canvas that can be hidden; implemented with automated checks, and a check in the running app
  remains pending.
- **Also in flight:** [Story 78](stories/STORY-20260928-toast-notifications.md) — notices become a
  stack of toasts in the canvas's top-right corner, each with a tone, actions, and a lifetime, which
  pauses while the pointer rests on the stack; implemented with automated checks, and a check in the
  running app remains pending.
- **Also in flight:** [Story 79](stories/STORY-20260928-sandboxed-auto-mode.md) — a fourth mode, Auto,
  runs what the provider's sandbox contains without a card and asks for what leaves it; shipped for
  Codex and verified with real turns, and Codex's approval reviewer is pinned to the user. Claude
  Auto is not implemented: its sandbox could not be probed on this machine without `sudo`
  (`socat`, and an AppArmor profile for bubblewrap).
- **Also in flight:** [Story 80](stories/STORY-20260929-global-instructions.md) — agents get your
  global instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`) as text by default, the Arena
  shows them and holds a switch per provider, a session can carry its own Use or Isolate choice
  (session format 7), and a Docker worker sees an allowlist of the provider folder read-only;
  verified with real Claude turns and a real Docker daemon, and a signed-in Docker Codex turn and a
  check in the running app remain pending.
- **Also in flight:** [Story 81](stories/STORY-20260930-paste-image-into-chat.md) — an image pasted
  into the composer, or dropped on it, becomes a chip and is sent with the next message for that
  turn only; the message records its type and size (session format 8). Implemented with automated
  checks; a real screenshot with real Claude and Codex turns remains pending.
- **Shipped:** [Story 73](stories/STORY-20261003-title-bar-tabs.md) — session tabs live in the
  title bar; every active scoped session has a tab, with keyboard navigation, neighbour focus,
  and stored layouts preserved. TypeScript, build, unit/browser checks and review passed; three
  additional spatial/VR browser checks remain unverified because Chrome could not create WebGL contexts.
  The November 16 follow-up widens tabs and shrinks them to fit, and adds a project archive picker
  with Restore to the bench. All 162 focused unit checks, 23 production-browser cases, TypeScript,
  isolated build, both-theme desktop/phone screenshot inspection and independent review pass.
  The November 20 follow-up combines the old session menus into one large archive chevron, enlarges
  the project caret, removes slash separators and idle dots, and keeps active tabs available after
  view closing. All 114 focused unit checks, 77 distinct production-browser cases, TypeScript,
  isolated build, both-theme desktop/phone screenshot inspection and independent review pass;
  wider external-archive and canvas-reload verification gaps are recorded in the story.
  The November 21 mobile follow-up replaces tabs with a current-session dropdown containing active
  sessions and project archives, hides the navigation logo and moves Enter VR into Machine settings.
  All 93 focused unit checks, 27 production-browser cases, TypeScript, isolated build, both-theme
  desktop/phone screenshot inspection and independent review pass; two unchanged-head VR failures
  are recorded in the story.
  The November 26 follow-up puts the installed Chrome app's header beside the native window controls
  when there is room. TypeScript, isolated build, 42 Chrome cases, installed Linux window checks,
  both-theme screenshot inspection, and independent review pass. Existing test limits are recorded
  in the story.
  The running application has not been rebuilt or restarted.
- **Next shell story:** Story 74, status-bar — planned in the workbench shell epic. The development
  queue's next implementation item is Q5, Story 7's persistent repository model.
- **Shipped:** [Story 109](stories/STORY-20261016-session-header-actions.md) — clarified session
  actions and made last-tab close survive reload. Story 112 refines the controls; its original
  Astra consultation/review and focused offline/browser checks passed.
- **Shipped:** [Story 112](stories/STORY-20261020-tab-close-and-reply-archive.md) — each session
  tab's × now means Archive this session, with guarded per-session archiving, Undo, retained drafts
  and focus; Delete still closes only the view. The November 3 follow-up passes 90 focused unit
  checks, 20 distinct production-browser checks, TypeScript, isolated build, both-theme desktop/phone
  screenshot inspection and independent review. The running app has not been restarted.
- **Shipped:** [Story 114](stories/STORY-20261026-activity-bar.md) — inset activity buttons have
  a short selection marker, and Arena, Inbox, and More stay together at the bottom across session,
  Arena, Inbox, and welcome screens. TypeScript, production build, 20 focused unit tests, five
  browser checks, both-theme desktop/phone screenshot inspection and independent review pass.
  The running app has not been restarted.
- **Shipped:** [Story 118](stories/STORY-20261030-inset-desktop-panes.md) — Changes, Canvas,
  Conversation and the navigation rail use aligned inset frames with quiet outlines and rounded
  corners. Pane headers share minimum heights; navigation gaps match, and large badges stay compact.
  Gutters preserve pane minimums and resize controls; the single-dock threshold is 740px so either
  dock fits. TypeScript, isolated build, 30 focused unit checks, 27 production-browser checks,
  both-theme desktop/phone screenshot inspection and independent review pass.
  The navigation follow-up also passes 21 focused unit checks and eight production-browser checks.
  The running app has not been restarted.
- **Shipped:** [Story 121](stories/STORY-20261101-push-from-changes.md) — Push and Publish in Changes
  send the current branch with the user's credentials, guarded against a `.git/config` a worker could
  have written when `CODEAI_GIT_PUSH_CONFIG_CHECKS=true`; the configuration allowlist is off by default.
  Details and the checks that passed are in the story. The running app has not been rebuilt or restarted.
- **Shipped:** [Story 122](stories/STORY-20261102-multiple-access-origins.md) — paired HTTPS accepts
  explicit additional origins for LAN and Tailscale addresses on the same port, retaining pairing
  and per-request same-origin checks. All 183 focused tests, TypeScript, an isolated production build,
  a real TLS/Next.js check through two IPs and independent review pass. Real remote-device use remains
  unverified; private settings and certificates are unchanged, and the running app has not been restarted.
- **Shipped:** [Story 124](stories/STORY-20261104-file-review.md) — file review offers wrapping,
  a draggable/keyboard divider, full-screen restore and complete current-file Markdown preview.
  Preview reads require Linux and are bounded to 512 KiB. All 69 focused unit checks, TypeScript,
  isolated build, 30 production-browser checks, both-theme desktop/phone screenshot inspection
  and independent review pass. The running app has not been restarted.
  The November 20 follow-up renders Mermaid fences in Files and Changes Markdown previews with
  shared theme/security policy and source fallback; 23 focused unit checks, 34 distinct browser
  cases, TypeScript, isolated build, both-theme desktop/phone screenshot inspection and review pass.
  The running application has not been rebuilt or restarted.
- **Shipped:** [Story 125](stories/STORY-20261104-repository-panel.md) — Repository has Changes/
  History tabs, a compact inset branch row, and repository management behind a small button.
  Recent Git history loads on demand; 179 focused unit checks, 77 distinct browser cases,
  TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent
  review pass. An unrelated wider phone archive/title-revision conflict is recorded in the story.
  The running app has not been restarted.
- **Shipped:** [Story 126](stories/STORY-20261104-auto-refresh-repository.md) — the selected
  repository refreshes on opening, browser activation and completed agent streams, preserving
  file review and lazy history through refresh failures. All 40 focused unit checks, 61 distinct
  production-browser cases, TypeScript, isolated build and independent review pass.
  The running app has not been restarted.
- **Shipped:** [Story 128](stories/STORY-20261105-conversation-urls.md) — conversation URLs restore
  each browser tab's machine/project/session, with host-default routing, independent drafts,
  native links/history and activation refresh/run recovery. All 65 focused unit checks, 84 distinct
  production-browser cases, TypeScript, isolated build, both-theme desktop/phone screenshot
  inspection and independent review pass. The recorded wider phone archive/title-revision
  conflict remains; the running app has not been restarted.
- **Shipped:** [Story 129](stories/STORY-20261106-workspace-subscriptions.md) — workspace
  subscriptions replace the Arena's two-second poll, sharing local snapshots and attached-executor
  streams, pushing saved/run changes and scheduling archive/retention deadlines. All 1,897 unit tests,
  128 distinct production-browser checks, TypeScript, isolated build and independent review pass.
  Real attached-executor TLS streaming and physical headset acceptance remain unverified;
  the running app has not been rebuilt or restarted.
- **Shipped:** [Story 131](stories/STORY-20261106-local-file-links.md) — local chat links open
  repository files at referenced lines, and Files has its own activity-bar view with a lazy,
  expandable folder tree beside Repository's Changes/History. All 153 focused unit checks,
  63 distinct production-browser checks, TypeScript, isolated build, both-theme desktop/phone
  screenshot inspection and independent review pass. The November 23 follow-up keeps local link text
  in copied handoff selections and adds **Copy link target** by mouse or keyboard. The story records
  the browser regression and existing wider-suite failures. The November 27 follow-up previews
  linked repository images and downloads archives from the repository. The running app still
  needs a rebuild.
- **Shipped:** [Story 132](stories/STORY-20261106-participant-context-usage.md) — compact context
  circles beside the conversation agent and each Arena provider show percentages and token counts
  in tooltips, with live conversation updates and saved per-participant Arena readings. The initial
  implementation passed all 1,969 unit tests and 22 browser checks; the November 7 follow-up passes
  98 focused unit checks, 20 distinct production-browser checks, TypeScript, isolated build,
  both-theme desktop/phone screenshot inspection and independent review. Real provider turns remain unverified;
  the running app has not been rebuilt or restarted.
- **Shipped:** [Story 135](stories/STORY-20261107-queue-project-sessions.md) — new-session setup has
  a secondary Queue session button; ideas wait for earlier conversations on the repository to be
  archived, while their follow-ups remain usable. Queued message text is editable in its conversation
  with saved evidence, conflict detection and cancellation/promotion guards. The November 9 follow-up
  passes 274 focused unit checks, 20 distinct production-browser checks, source TypeScript, isolated
  webpack build, both-theme desktop/phone screenshot inspection and independent review.
  New-session setup also queues with Ctrl/Cmd+Enter and shows a compact count of active sessions
  in the selected project beside launch actions; 30 focused unit checks, 26 distinct browser cases, source
  TypeScript, isolated build, both-theme screenshot inspection and independent review pass.
  The November 16 follow-up adds Queue session… to the open project's New menu, reusing message
  setup without leaving the current conversation; 32 focused unit checks, 33 production-browser
  cases, TypeScript, isolated build, both-theme desktop/phone screenshot inspection and review pass.
  The November 20 follow-up closes queued setup immediately, shows pending feedback until acceptance,
  and offers Review setup with retained evidence and exact retry after failure. Focused unit/browser
  checks, TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent
  review pass; an existing title-tab focus failure is recorded in the story.
  Queued turns survive process restart through Story 149. The November 24 follow-up adds **Run
  now** in Arena and the conversation so one queued session can skip the archive wait while
  checkout locks and concurrency limits apply. The running app has not been rebuilt or restarted.
- **Shipped:** [Story 134](stories/STORY-20261107-arena-session-tiles.md) — desktop Arena offers
  project-grouped session tiles with saved-message previews, quick replies and approvals; drafts and
  exact delivery retries survive reload. All 93 focused unit checks, 27 production-browser checks,
  TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent review
  pass. The composer follow-up sends on Enter, uses an inline Send arrow and follows the session's
  mode without a dropdown; 28 focused unit checks, nine browser journeys, TypeScript, isolated build,
  both-theme screenshot inspection and independent review pass. Clipboard images now have removable
  previews and image-only sending, with the repeated agent/mode caption removed; 37 focused unit
  checks, 14 browser journeys, TypeScript, isolated build, both-theme screenshot inspection and
  independent review pass. The compact-header follow-up moves shared repositories to project headings
  and puts title/Archive above status/agent/context/time; 25 focused unit checks, 39 distinct browser
  cases, TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent
  review pass. Active projects and cards now keep their initial positions until page reload, with
  new items appended; 30 focused unit checks, 30 production-browser checks, TypeScript, isolated
  build and independent review pass. Active Tiles now uses full-width wrapping project panels with
  session tiles inside: up to three panels per row, with populated panels filling spare width;
  24 focused unit checks, 42 production-browser checks, TypeScript,
  both-theme screenshot inspection and independent review pass. The isolated browser build uses
  webpack compile/generate because existing font/route checks block the normal build; details are
  in the story. The November 9 follow-up distinguishes blue Running, green Ready for one hour
  after a reply, and neutral Idle; completion unread markers survive run expiry and clear on
  successful visible conversation loads. All 111 focused unit checks, 22 production-browser
  checks, source TypeScript, isolated build, both-theme screenshot inspection and independent
  review pass. The November 11 follow-up puts empty projects in compact columns and equalizes
  populated panel/session row heights; all 29 focused production-browser checks, TypeScript,
  isolated build, both-theme screenshot inspection and independent review pass.
  The November 17 follow-up moves Arena actions into the navbar, removes the introduction and
  Archived count, and reclaims project space; verification and wider-test limits are in the story.
  The running app has not been rebuilt or restarted.
- **Shipped:** [Story 133](stories/STORY-20261107-responsive-chat-drafts.md) — desktop typing
  updates the composer directly, with coalesced draft saves and synchronous latest-text sending.
  All 128 focused unit checks, 53 distinct production-browser cases, TypeScript, isolated build
  and independent review pass. The user's remote browser remains unverified;
  the running app has not been rebuilt or restarted.
- **Shipped:** [Story 130](stories/STORY-20261106-compact-session-setup.md) — new sessions use a
  compact composer, an Attach menu, visible project/provider/mode and one closed Settings panel; general
  launches remember their machine, and progress replaces the submitted form. Draft recovery and
  Discard draft remain explicit. All 40 focused unit checks, 89 distinct production-browser cases,
  TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent review
  pass. The November 13 follow-up exposes model/effort beside Provider and Mode with Settings closed;
  all 32 focused unit checks, 14 production-browser cases, TypeScript, isolated build, both-theme
  desktop/phone screenshot inspection and independent review pass.
  **Open session workspace** moves the unsent draft into the full session. Clicking an attached image
  also opens it on that session's canvas. Starting or queueing from setup requires a written or
  dictated first message, including from New chat, continuation, and the workspace session picker.
  A wider tab-return focus failure also reproduces on the pre-change build and is recorded
  in the story. The running app has not been rebuilt or restarted.
- **Shipped:** [Story 127](stories/STORY-20261104-arena-project-actions.md) — Arena creates projects
  with an optional repository and starts sessions from each active project heading; empty projects
  remain visible, and pending setup/recovery stays intact. The November 20 follow-up adds project
  Rename/Delete in Arena and shared retryable dialogs in the project picker, preserving repository
  files, conversations and drafts. All 104 focused unit checks, 15 new and 51 existing browser cases,
  TypeScript, isolated build, both-theme desktop/phone screenshot inspection and independent review
  pass; two existing phone overflow assertions reproduce on the preceding build and are recorded
  in the story. The running application has not been rebuilt or restarted.
- **Shipped:** [Story 123](stories/STORY-20261103-conversation-titles.md) — conversations receive a
  short background-generated title after their first successful reply, using the same provider and
  login, with small-model selection, bounded failure fallback and live tab/header updates. All
  1,798 offline tests, TypeScript, isolated build, production-browser checks, real Claude/Codex title
  probes and independent review pass. The running app has not been restarted.
- **Shipped:** [Story 120](stories/STORY-20261031-mobile-pane-maximize.md) — phone modules
  fill the width above a bottom bar, with a compact header/composer; Conversation, Canvas and the
  side panel maximize and restore their saved arrangement on desktop and phones; docked, Maximize
  shows only beside another pane. Long file lists
  and diffs scroll with Back and Restore in reach. TypeScript, isolated build, 112 focused unit
  checks, 100 distinct production-browser checks, both-theme screenshot inspection and independent
  review pass. Physical phone keyboard and Quest checks remain unverified. The running app has not
  been restarted.
- **Shipped:** [Story 117](stories/STORY-20261028-claude-duplicate-replies.md) — Claude block
  snapshots retain message and stream-block identity, replayed snapshots are ignored, and saved
  duplicate replies display once while preserving original history. All 114 focused unit checks,
  three production-browser checks, TypeScript, the isolated build and independent review pass.
  The running app has not been restarted.
- **Shipped:** [Story 116](stories/STORY-20261028-message-navigation.md) — compact arrows in user
  headers and response footers jump between prompts and stopped replies. All 91 selected unit checks,
  16 browser checks, TypeScript, production build, both-theme desktop/phone inspection and independent
  review pass; one previously recorded stale composer assertion is excluded. The running app has not been restarted.
- **Shipped:** [Story 115](stories/STORY-20261026-compact-reply-actions.md) — Archive sits beside
  borderless New chat in the conversation header, with spaced 40px phone controls; reply footers keep
  timestamp, Copy and navigation. Running tools show spinners; restore controls precede the triggering
  user message, and only specific history omissions are shown. The November 3 follow-up passes
  75 focused unit checks, 14 browser checks, TypeScript, production build, both-theme desktop/phone
  inspection and independent review.
  The running app has not been restarted.
- **Shipped:** [Story 113](stories/STORY-20261023-quiet-message-activity.md) — desktop message
  headers omit repeated mode badges, and compact tool rows show accessible result dots with full
  details on expansion. TypeScript, production build, 74 focused unit checks, 14 browser checks,
  both-theme desktop/phone screenshot inspection and independent review pass; two unrelated stale
  test assertions are recorded in the story. The running app has not been restarted.
- **Shipped:** [Story 110](stories/STORY-20261020-desktop-workspace-design.md) — quieter desktop
  navigation, readable typography, focused conversation starters, one composer surface, a full-width
  welcome screen and roomier Arena rows. TypeScript, isolated build, 41 focused unit tests,
  69 browser checks, light/dark screenshot review and independent review pass. The running app
  has not been restarted.
- **Shipped:** [Story 111](stories/STORY-20261020-coalesce-live-turn-snapshots.md) — live streams
  coalesce pending history snapshots before serialization, preserving approvals, exact replay,
  and final delivery through large activity bursts. Focused regressions, TypeScript, isolated build,
  production-browser checks and Astra review pass. The full suite has one confirmed pre-existing
  composer assertion failure. The running app has not been restarted.
- **Shipped:** [Story 6](stories/STORY-20261003-agent-emitted-software-model.md) — explicit `/model`
  turns emit typed LLM suggestions alongside Mermaid, with stable server-generated ids, atomic
  validation and bounded temporary checkout accumulation. Three independent real-Claude passes
  retained all five scoped entity ids and three relation ids. TypeScript, production build,
  1,038 unit tests, both-theme production browser checks and end-of-work review passed.
- **Shipped:** [Story 82](stories/STORY-20261001-native-security-level.md) — Native Local Claude and
  Codex writing modes load your own setup, with Accept edits, Auto, and Full access alongside Agent;
  Guarded remains the default. Real-provider probes, automated checks, and review passed. Claude
  Ask/Plan use tightened noninteractive permissions and user-only settings, and Native messages use
  session format 9. The first story of the [security levels epic](stories/EPIC-20261001-security-levels.md).
- **Shipped:** [Story 83](stories/STORY-20261001-turn-checkpoints.md) — writing turns save a private
  eligible-file checkpoint on the executing machine; desktop shows Restore files when available,
  preserves recovery failure feedback, and shares explicit checkout recovery with VR;
  failure/concurrency tests, production-browser checks and review passed. Recovery currently
  requires Linux; Git history/index, ignored/private files and external effects are excluded.
- **Shipped:** [Story 85](stories/STORY-20261002-auto-archive-inactive-conversations.md) —
  conversations automatically move to the recoverable archive after 48 hours without saved
  activity; owner-machine snapshots/loading, live-turn protection, Restore, automated checks,
  production-browser verification, and independent review passed. Workspace snapshots reuse compact
  summaries and read only changed histories. The threshold is fixed for now; the running app has
  not been restarted for this follow-up.
- **Shipped:** [Story 86](stories/STORY-20261002-new-chat-from-conversation.md) — New chat
  in the desktop conversation header creates a fresh session with the same project and agent
  settings, then closes the source tab while keeping its history. Offline checks, the production
  build, and all four focused browser checks pass.
- **Shipped:** [Story 87](stories/STORY-20261002-draw-on-pasted-images.md) — open a pending
  screenshot on the desktop canvas, draw over it, and send the bounded marked copy while keeping
  editable ink per image and session. Unit checks, TypeScript, the production build, 17 focused
  browser checks, and a subagent review passed.
- **Shipped:** [Story 88](stories/STORY-20261002-unlimited-approval-waits.md) — approval
  requests wait without expiry by default; `CODEAI_APPROVAL_TIMEOUT_MS=0` disables expiry and
  positive values retain optional auto-denial. Offline checks, TypeScript, and independent review passed.
- **Shipped:** [Story 89](stories/STORY-20261005-symlink-checkpoints.md) — turn checkpoints save
  symbolic links without following targets, and Undo restores retargeted/deleted links and file/link
  replacements. Existing checkpoints remain recoverable; all 1,083 offline tests, TypeScript and
  independent review passed. Populated-directory replacement by a link remains outside Undo.
- **Shipped:** [Story 90](stories/STORY-20261005-change-running-mode.md) — change supported modes
  during a queued, working, or approval-blocked turn on desktop and in VR; the same task resumes
  with its new policy, preserved evidence, checkout locking, checkpoint recovery, and remaining
  budgets. Offline tests, TypeScript, production build, both-theme browser checks and review passed.
- **Shipped:** [Story 91](stories/STORY-20261005-checkpoint-capacity.md) — writing turns recover
  tracked assets up to 8 MiB per file and 128 MiB per checkout; storage retention reserves active
  checkpoints before completed records. All 72 focused checks, TypeScript and independent review passed.
- **Shipped:** [Story 92](stories/STORY-20261005-session-worktrees.md) — choose a session-owned
  Local Git worktree on desktop, in Arena, or in VR, with immutable retry/recovery intents, fixed
  bindings, and exact New chat sharing. All 1,096 unit tests, TypeScript, the production build,
  ten focused browser checks, real-provider probes, and independent review passed. Attached
  executor routing used a TLS fixture; production remote-listener pairing and physical Quest use
  remain unverified.
- **Shipped:** [Story 93](stories/STORY-20261006-stable-checkout-discovery.md) — a repository marker
  on the configured root no longer hides nested checkouts or breaks their saved session bindings;
  66 focused checks, TypeScript, read-only host resolution and independent review passed.
- **Shipped:** [Story 94](stories/STORY-20261006-isolate-codex-sandbox-probe.md) — Codex sandbox
  readiness runs in a private disposable directory, keeping its metadata placeholders away from
  the repositories root; 56 focused checks, TypeScript, installed-Codex readiness and review passed.
- **Shipped:** [Story 95](stories/STORY-20261007-docker-worktrees.md) — Local managed worktrees
  remain available after Docker provisioning, and Docker can use verified managed worktrees with
  bounded Git metadata mounts. All 1,167 offline tests, TypeScript, production build, five browser
  checks, real Docker Git/mount checks and independent review passed. Signed-in provider turns,
  production attached-executor transport and physical Quest use were not rerun.
- **Also in flight:** [Story 97](stories/STORY-20261007-compose-new-session.md) — shared session
  setup from Arena and the managed CodeAI gear shortcut, with first-message evidence, background
  launch, durable retries, and desktop/VR presentation; merge review preserves scoped worktree
  admission and repairs launch recovery. All 1,240 unit tests, TypeScript, the production build,
  59 browser checks and independent review pass; physical Quest 3S acceptance remains pending.
- **Shipped:** [Story 96](stories/STORY-20261007-stop-arena-git-helper-churn.md) — Arena source
  listing uses lightweight filesystem checks instead of spawning Git helpers and holding checkout
  leases; full worktree creation validation and restart exclusions remain. All 1,177 tests,
  TypeScript, the production build and independent review passed. Observation in the rebuilt
  running app remains a follow-up.
- **Shipped:** [Story 97](stories/STORY-20261007-codex-resume-without-history.md) — Codex resumes
  older threads without returning their history, keeping event bounds, thread identity and accurate
  delivery across mode changes. The installed CLI probe, automated checks and independent review
  passed; the running application has not been restarted.
- **Shipped:** [Story 98](stories/STORY-20261007-worktree-creation-admission.md) — worktree creation
  owns affected repository/Git scopes while proved unrelated checkouts remain usable; desktop,
  Arena and VR name blockers and retain explicit Retry. All 1,201 offline tests, TypeScript, build,
  six browser checks, real Docker checks and repeated independent review passed. Physical Quest,
  production attached transport and observation in the rebuilt app remain unverified.
- **Shipped:** [Story 99](stories/STORY-20261008-rotating-server-logs.md) — opt-in rotating server
  console files under `CODEAI_LOG_DIR` let agents investigate from the checkout; 58 focused tests,
  TypeScript, isolated Next.js smoke checks and independent review passed.
- **Shipped:** [Story 100](stories/STORY-20261008-optional-agent-timeout.md) —
  `CODEAI_AGENT_TIMEOUT_MS=0` disables the Ask/Plan execution clock, and `CODEAI_BUILD_TIMEOUT_MS=0`
  independently disables it for writing modes, for Claude/Codex and Local/Docker where supported.
  The November 5 follow-up passes 350 focused checks, TypeScript and independent review; the local
  writing setting is zero, and the running app has not been rebuilt or restarted.
- **Shipped:** [Story 102](stories/STORY-20261009-codex-subagent-approvals.md) — verified Native
  Codex review subagents use their parent conversation's permission cards; stale ancestry/turns
  close cards, and teardown interrupts verified descendants. All 1,355 offline tests, TypeScript,
  build, real Native Auto/Agent routing probes and repeated independent reviews passed. Browser,
  production attached transport and physical Quest were not rerun; the application was not restarted.
- **Shipped:** [Story 104](stories/STORY-20261008-quiet-arena-settings.md) — the security notice can
  be dismissed, Docker/provider updates and global-instructions defaults live under the gear's
  Machine settings, and new-session instructions live under Advanced settings. Focused offline
  checks, TypeScript, production build, browser checks and screenshot/diff review pass.
- **Shipped:** [Story 107](stories/STORY-20261013-chronological-chat.md) — durable chronological
  chat activity, approvals above the composer, accepted-draft clearing, safe delivery reconciliation,
  stable scrolling, and compact conversation controls. Format 13 preserves bounded tool history;
  all 1,539 offline tests, TypeScript, isolated production build, 157 desktop/immersive browser cases,
  real Claude/Codex read probes, screenshot review, and repeated independent reviews pass. Real
  provider approval actions, signed-in Docker turns, production attached transport, and physical
  Quest were not rerun; the running app has not been restarted.
- **Shipped:** [Story 106](stories/STORY-20261013-mui-desktop-ui.md) — ordinary desktop controls
  and panels use compact MUI components with one shared light/dark/system theme. All 1,457 offline
  tests, TypeScript, isolated production build, 141 desktop browser checks, available spatial/XR
  checks, 84 reviewed screenshot baselines, and two implementation reviews pass. Initial desktop
  JavaScript grows by 104.4 KiB gzipped. The running app has not been restarted.
- **Shipped:** [Story 105](stories/STORY-20261008-create-worktrees-during-turns.md) — create and
  start an independent Local worktree beside an existing source or verified sibling task, including
  the gear's background launch and provisioned Docker Git helpers. Retry preserves clean retained
  creation after transient helper failure. Offline checks, TypeScript, build, six browser checks,
  real Docker metadata/turn checks and independent review pass; the running app has not been restarted.
- **Shipped:** [Story 65](stories/STORY-20260921-tolerate-newer-session-format.md) — a session in a
  newer format hides only that session instead of closing the store; Stories 63 and 64 depended on it.
- **Shipped:** [Story 103](stories/STORY-20261009-codex-subagents.md) — requested Codex
  subagents keep the turn's permissions, share approval handling and consolidate into the parent's
  answer; delegated command cleanup includes a Linux process fallback that retains locks while
  termination, ownership or inventory is unconfirmed. Integrated with Story 102; host fallback
  force-stops workers and the launcher after SDK cleanup to avoid TERM-handler replacements.
  Completed root answers survive the runner's forced shutdown after confirmed cleanup; the
  October 11 follow-up passes 179 focused checks, TypeScript and independent review.
  The December 1 follow-up preserves a completed Codex answer with a cleanup warning, records
  the failed cleanup step, and keeps automatic continuation gated on a successful run.
  All 1,442 offline tests, TypeScript, the isolated production build, real Native/Guarded probes and
  repeated security/lifecycle reviews pass. macOS coverage is simulated; browser, signed-in Docker, attached
  transport and Quest were not rerun. The running app has not been restarted.
- **Plan of record:** [vision.md's sequence](docs/vision.md#sequence) for breadth (the arena and the
  machines behind it), the [software-model epic](stories/EPIC-20260705-north-star-roadmap.md) for
  depth (the model, lenses, and the change loop), and the
  [immersive workspace epic](stories/EPIC-20260905-immersive-workspace.md) for VR delivery, and the
  [workbench shell epic](stories/EPIC-20260925-workbench-shell.md) for the flat desktop shell, and the
  [security levels epic](stories/EPIC-20261001-security-levels.md) for how much a machine lets agents
  do on their own. Naming:
  [vocabulary.md](docs/vocabulary.md).

## Commands

All commands run from the repository root.

```sh
npm run dev        # Next.js dev server on 3023 (Turbopack, output in .next/dev)
npm run devs       # the same over HTTPS on the LAN for a headset — unauthenticated, see docs/user-guide.md
npm start          # production server on 3023, after npm run build
npm run start:remote # paired personal-device HTTPS server, after npm run build
npm run start:managed # the same server under a parent that can build, swap, and roll back releases
npm run device:pair # issue a ten-minute, single-use pairing code
npm run machine:pair # issue a ten-minute, single-use executor pairing code
npm run machine:attach -- ORIGIN CODE # attach an executor from the home machine
npm run machine:list # list attached executors
npm run machine:detach -- MACHINE_ID # detach one executor
npm run machine:peers # list homes authorized by this executor
npm run machine:revoke -- HOME_MACHINE_ID # revoke one home on this executor
npm run build      # production build (Turbopack)
npm run lint       # strict TypeScript check (tsc --noEmit) — there is no ESLint/Biome setup
npm test           # Vitest suite, offline, with fake Claude/Codex executables
npm run test:watch # the same suite in watch mode
npm run test:e2e   # production build into .next-e2e + Playwright against installed Chrome
npm run docker:provision # build the pinned worker image and record the Docker profile
npm run docker:login -- PROVIDER # sign a provider in inside the shared Docker home
npm run docker:cleanup -- SESSION_ID PARTICIPANT_ID # remove one participant's Docker resources
npm run docker:upgrade # print the Docker CLI versions; -- PROVIDER VERSION checks and switches one
npm run test:docker # probe the real Docker runtime; needs a running daemon
```

`legacy/` is excluded from the TypeScript project, the Vitest include set, and the Playwright test
directory. Nothing in the root build traverses it.

`next dev` maintains the `nextjs-agent-rules` block at the end of this document. Next also writes
the Git-ignored `next-env.d.ts`, which imports the route validator from the build directory in use.
Keep generated build paths out of `tsconfig.json` so a build checks only its own generated routes.

Optional server diagnostics: `CODEAI_LOG_DIR=./logs` copies stdout/stderr from the normal server
commands into Git-ignored `logs/server.log` and numbered archives (`.1` is newest). Read these
paths explicitly when investigating runtime problems; `rg --files` may skip ignored logs.
`CODEAI_DEBUG_AGENT=1` includes existing compact agent diagnostics. See [Server log files](docs/user-guide.md#server-log-files).

## Source ownership

| Path | Owns |
|------|------|
| `src/app/` | Next pages, layout, global CSS, and route handlers |
| `src/features/shell/` | Application composition (`AppShell`) |
| `src/features/shell/immersive/` | The VR workspace: panels, tools, layout, input, capture, and reports |
| `src/features/agents/` | Activity timeline, participants, modes, permission cards |
| `src/features/arena/` | Host-wide session cards, Inbox derivation, workspace subscriptions, device read state, and the machine's Docker and Global instructions sections |
| `src/features/devices/` | Personal-device pairing gate and paired-device management UI |
| `src/features/conversation/` | Transcript, composer, drawer, session selection, public snapshot helpers, and the preparation of pasted or dropped images |
| `src/features/diagram/components/` | Canvas, cards, navigation, drawing and evidence UI |
| `src/features/diagram/mermaid/` | Mermaid validation policy and SVG renderer |
| `src/features/diagram/annotations/` | Drawing state and composite export |
| `src/features/diagram/spatial/` | Desktop spatial room, spatial diagram model, and the GPU resource ledger shared with VR |
| `src/features/projects/` | Project selection UI |
| `src/features/reports/` | The shared CodeAI report owner, the flat Reports tab, and report labels |
| `src/features/lifecycle/` | Build & restart in the browser: the pure confirm/build/restart/reconnect flow, its owner, and the More-menu section |
| `src/features/repository/` | Repository tree, status, and diff UI and client state |
| `src/server/agents/` | Provider policies, adapters, preflight, process runners, and the user's global instructions: file resolution, the machine's switches in `<dataDir>/instructions/`, and the framed text |
| `src/server/conversation/` | Prompt, transcript, response parsing, orchestration |
| `src/server/repository/` | Checkout discovery, the self-project rule, fixed read-only git invocations, guarded push/branch switching, and bounded context |
| `src/server/runs/` | Run lifecycle and permission broker |
| `src/server/storage/` | Project/session store, durable server records, promoted report evidence under `<dataDir>/attachments/`, per-run attachment directories under `<dataDir>/run-attachments/` |
| `src/server/config.ts` | Environment resolution and limits |
| `src/server/boundedTextFile.ts` | Whole-or-nothing reads of the user's own small text files (personal Git ignore, global instructions) |
| `src/server/devices/` | Hashed pairing/device records, cookies, transport and route authorization |
| `src/server/diagnostics/` | Immersive reports in the home machine's data directory, and their self-project-only reads |
| `src/server/lifecycle/` | A managed server's side of Build & restart: the private parent channel, status, and the scheduler's maintenance lease |
| `src/server/execution/` | Optional Docker execution: container profile, runtime, recovery, process transport, and the allowlist of user customizations a worker may see |
| `src/server/voice/` | Loopback-only transcription client for voice dictation |
| `src/server/machines/` | Machine pairing, registry, snapshot collection, and allowlisted gateway |
| `src/shared/` | Wire schemas, limits, identities, types crossing the browser/server boundary |
| `desktop/` | Electron launch and connection, native window controls, and Forge installers |
| `test/`, `e2e/` | Vitest suite and Playwright suite |

`@/*` resolves to `src/*` in both TypeScript and Vitest. Prefer `@/…` for anything outside the
importing file's own directory; keep `./…` for same-directory siblings.

## Safety boundaries

- **Client components must not import `src/server`.** Provider execution, git invocation, and
  server storage stay behind route handlers.
- **Route handlers must not import browser storage or DOM modules.** The client snapshot helpers,
  `compositeExport`, and the Mermaid SVG renderer are browser-only.
- **`src/shared` must stay side-effect free** — no Node built-ins, no DOM access. It is imported
  from both sides.
- Provider capability is server-owned. The browser names a supported mode and, optionally, a model
  and effort from the choices the executing machine lists for that provider, a new session's
  global-instructions choice, and this machine's switch for a provider, and nothing else; the
  executable, tool list, allowlist, permission mode, sandbox, model flags, and the instruction
  file's path and text are resolved on the server. An unknown mode, or an unlisted model or effort, is a 400; a mode the addressed provider
  does not advertise is a 409.
- At **Guarded**, Local Agent edits the real working tree after per-action approval and runs as the desktop user.
  Local Auto (Story 79, Codex only) runs without individual approval inside the provider's
  operating-system sandbox: the checkout except `.git`, `.codex`, and `.claude` at its root (a
  nested repository is not protected), with no network.
  Anything that leaves the sandbox raises Agent's card. CodeAI never detects dangerous commands
  itself and never lets a model answer an escalation. Do not widen the sandbox profile
  (`CODEX_AUTO_PROFILE`) or relax its echo check without a recorded real-provider probe. Two rules
  outside the sandbox keep it meaningful: host Git reads keep `safe.bareRepository=explicit`, and
  Auto is refused while the data directory is inside the checkout or a temp directory.
  Optional Docker execution (Story 57, release verification pending) uses a pinned non-root worker:
  Docker Agent edits the mounted checkout autonomously; Ask/Plan mount it read-only. There is no
  separate working copy. A CodeAI-managed worktree additionally binds its recorded common Git
  directory read-only; Agent overlays writable objects/refs/logs and only that worktree's metadata.
  Its source checkout is absent and source index/HEAD/configuration stay read-only. Shared branch
  refs/objects remain shared Git state and are outside Undo. Only verified durable journal records
  grant these mounts; arbitrary linked worktrees remain unsupported. Ordinary-source writers are
  excluded while a linked worker or directly bound helper holds the common metadata lease.
  A managed Git helper alongside an already running Local source writer pins the journal-verified
  common-directory inode through a temporary read-only local-driver volume; readers and descriptor
  remain held until container and volume cleanup are confirmed. Provider workers retain their
  direct mounts and source-writer exclusion. Writing turns save
  bounded eligible-file checkpoints on the executing host,
  outside worker mounts; explicit Undo refuses newer changes and changed Git HEAD/index. New Docker participants share a persistent provider home per
  installation/provider; existing individual homes retain their native history. Never mount the running CodeAI installation or provider host
  storage; see [the Docker execution contract](docs/docker-execution.md). The one exception
  (Story 80): a Docker turn whose Global instructions choice is on binds a fixed allowlist of the
  user's provider folder read-only under `/user/<provider>` (the instruction files, `skills/`,
  `agents/`, `commands/`, `prompts/`), never the folder. Do not add an entry to
  `PROVIDER_CUSTOMIZATIONS` or loosen `resolveUserPath` or the protected-path check without a
  recorded review: everything else in those folders holds credentials, tokens, or other projects'
  transcripts. A link that lives where a turn can write (the repositories root, a temp directory)
  is never followed, and nothing there is ever a bind source.
- At Guarded and in Docker, the user's global instructions reach a provider as text only
  (`--append-system-prompt` for Claude, `developerInstructions` for Docker Codex), read on the server whole or not at all, through
  `resolveUserPath`: never through a symbolic link under the repositories root or a temp directory,
  and never from a provider folder's private files. A file that lies where a turn can write is read
  only with proof that the open handle is the resolved file (`readBoundedTextFile` with `exactly`):
  there, a path is only as good as the moment it was checked. At Guarded, Claude
  stays in safe mode and Codex keeps its disabled features: never load hooks, skills, plugins, MCP,
  or settings natively to honor them. Instructions are guidance, never a boundary: no mode, sandbox,
  or approval may depend on them.
- **Native** is machine-set with `CODEAI_SECURITY_LEVEL`, fixed for the process, and Local only.
  Local writing turns load the user's provider setup: Claude omits safe mode and isolation flags;
  Codex leaves integrations, network/writable-root settings, and the approval reviewer to the user.
  Codex still disables `request_permissions_tool` and `exec_permission_approvals`, because CodeAI
  grants approval for one action per card. Native Agent, Accept edits (Claude), Auto, and Full access take
  exclusive checkout access and the build budget. Full access reaches everything the desktop user
  can reach, including checkpoint storage. Undo covers eligible checkout files only; it never
  restores private/ignored files, Git history/index, external actions or writes elsewhere.
  CodeAI never reads provider credentials itself.
  Ask and Plan keep Guarded isolation at both levels: Local Claude uses noninteractive default
  permissions and user-only setting sources, so planted project rules cannot grant shell writes.
  Docker keeps its existing profile and customization allowlist. Pairing, exact HTTPS origins,
  server-owned capability resolution, budgets, cancellation, and session persistence hold at both
  levels. No browser request may set the level. A Native writing turn can plant provider settings
  that later writing turns load. An explicitly isolated session cannot run Native Claude writing.
- Remote personal-device access must use `start:remote`, explicitly configured exact HTTPS origins,
  a certificate the device trusts, and a paired credential. Ordinary HTTP/startup fails closed in paired mode. The
  one exception is the [development-only headset loop](docs/user-guide.md#develop-against-a-headset) (`npm run devs`): it is
  unauthenticated by design and for a network where every device is trusted. Do not extend it.
- Never read, copy, log, or persist provider credentials. `.env*` other than `.env.example` is
  ignored and must stay untracked.
- **Push** (Story 121, `src/server/repository/gitPush.ts`) is the only CodeAI Git command that runs on the
  host with the user's credentials, after provisioning included, under a `.git/config` a worker may have
  written. Do not add a key to `ALLOWED_LOCAL_KEY` in `gitLocalConfiguration.ts` that can run a command or redirect traffic, add a
  transport to `PUSH_PROTOCOLS`, pass more environment, run hooks, or let an attached machine reach it,
  without a recorded review.
- **Branch switching** (Story 137, `src/server/repository/gitBranches.ts`) is an offline host
  mutation after the same local-configuration gate, contained-metadata proof and exclusive checkout
  admission. Related writers, moved managed worktrees and unproved ordinary metadata cannot bypass
  it. Hooks, filters, credentials, transport, force and submodule recursion remain disabled.

## Key conventions

- Mermaid source is the canonical stored diagram artifact. Diagrams are immutable; a revision is a
  new artifact, never a patch of an old one.
- Canonical project and session content (repository bindings, transcript, artifacts, marks, pins,
  roster, provider sessions, cursors) lives in revisioned host JSON. Browser memory owns
  device-only views, selection, panels, mode, drafts, and canvas cameras; `localStorage` persists
  that disposable device state and never the durable session record.
- Agent turns use the process-wide per-machine scheduler in `src/server/runs/runRegistry.ts`:
  two eligible turns by default, a bounded queue, one turn per session/provider session, shared
  Ask/Plan checkout reads, and exclusive Agent checkout execution.
- Settings are `CODEAI_*`; every one also accepts its former `CODEAI_WEB2_*` spelling
  (`src/server/config.ts`). The neutral name wins when both carry a value.
- Two identifiers keep their historical `web2` spelling: the default data directory
  `~/.code-ai/web2` and the retired, untouched browser prefix `code-ai:web2:v1:`. Likewise the
  `cartograph.*` wire schemas, the `cartograph:plan:*` delimiters, and the Codex
  `serviceName`/`clientInfo.name` are compatibility identifiers, not branding. Renaming any of them
  needs its own tested migration.
- Active user-facing copy says **CodeAI**. Historical story prose and
  `docs/design/Cartograph.dc.html` are historical artifacts and are left alone.

## Legacy runtime

The original static-analysis server, React Flow web client, and VS Code extension are archived
under [`legacy/`](legacy/README.md) with their reference documentation in `legacy/docs/`. They are
kept as a coherent historical snapshot: not maintained, not built, and not imported by the root
application. Their conventions (duplicated `types.d.ts`, Socket.IO events, project-relative
analyzer paths) apply only inside `legacy/` and must not be carried into `src/`.

## Docs

- [README](README.md) — product overview, quick start, and roadmap
- [User guide](docs/user-guide.md) — product behavior, safety model, and configuration
- [Architecture](docs/architecture.md) — the current client/server boundary
- [Vision — the arena](docs/vision.md) — the main product direction (aspirational)
- [Vocabulary](docs/vocabulary.md) — naming authority; use these words in new code, UI, and docs
- [The software model](docs/software-model.md) — the model/map north star (a chapter of the vision)
- [Sessions, machines, and records](docs/multi-project-session-environment.md) — engineering notes behind the arena
- [Experiment log](docs/experiment-log.md) — manual real-agent matrix
- [Legacy architecture](legacy/docs/architecture.md) — the archived analyzer runtime

## Stories (spec-driven loop)

Implementation stories (specs/handoffs) live in `stories/`, named `STORY-<YYYYMMDD>-<title>.md`.

Non-trivial changes are spec-driven:

1. **Spec first.** Write or extend a story using [`stories/TEMPLATE.md`](stories/TEMPLATE.md) before implementing (`Status: Draft`). A story must carry **acceptance criteria as `- [ ]` checkboxes** and a **"where the code is"** section anchoring to `file:line` — these are what make a spec executable rather than just prose.
2. **Implement against it.** Set `Status: In progress` and tick boxes `[x]` as each criterion is satisfied.
3. **Done = every box `[x]` and "How to verify" passes.** Flip to `Status: Shipped` and update the story to match what actually shipped. (Set `Superseded` instead if a later story replaces it.)

Stories sit under [docs/vision.md](docs/vision.md) (the arena vision) and [docs/software-model.md](docs/software-model.md) (the model/map north star); reference the relevant slice, phase, or MVP when scoping one, and use the vocabulary of [docs/vocabulary.md](docs/vocabulary.md).

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
