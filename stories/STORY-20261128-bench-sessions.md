# Story 158 — Bench sessions for later

**Status:** Shipped · **Type:** Full-stack

## Motivation

A conversation can be worth keeping close even when the user has finished working on it for today.
In the [Arena](../docs/vision.md), a project should show how much work is waiting on its bench.

## Current behavior (where the code is)

- The session store saves Bench and Resume at an expected revision. The first Bench upgrades the
  record to format 21. [Session storage](../src/server/storage/sessionStore.ts#L640)
- [Inactivity archiving](../src/server/storage/autoArchiveSessions.ts#L25) sweeps the active collection.
- [Workspace views](../src/features/shell/workspaceViews.ts#L298) reconcile tabs and device drafts against that collection.
- Arena groups benched conversations by machine and project. [Arena](../src/features/arena/Arena.tsx#L353)
- The conversation pane renders its title and actions in the [conversation header](../src/features/conversation/ConversationDrawer.tsx#L327).

## Desired behavior and acceptance criteria

- [x] More → Bench session takes an idle conversation out of active navigation. The tab × still archives.
- [x] A three-dot menu immediately after the conversation title offers Bench, Archive and Export on desktop and phone, with the same availability and draft recovery as the navigation menu.
- [x] In an open conversation, Bench session is visible as soon as the navigation bar’s More menu opens on a short phone or laptop screen.
- [x] An attached machine running an older release shows a disabled Bench action with an explanation.
- [x] A collapsed Benched (count) row appears in its Arena project, including No project. Resume opens the same conversation with its saved history and this device's draft after reload.
- [x] The open project’s header lists its benched sessions separately from archives, including when there is no active conversation. Resume opens the saved conversation and draft on desktop and phone.
- [x] Benched sessions survive inactivity and completion archiving. A busy or suspended turn and a stale revision cannot be benched. A successful bench releases work waiting behind the session.
- [x] Changes propagate to other views of the executing machine. Failed changes can be retried.

## How to verify

- Run `npm run lint` and `env CODEAI_DIST_DIR=.next-e2e npm run build`.
- Run `env CODEAI_DIST_DIR=.next-e2e npx playwright test e2e/session-bench.spec.ts e2e/title-bar-tabs.spec.ts e2e/arena-archive.spec.ts e2e/queued-session-setup.spec.ts` against that build. The browser cases cover desktop and phone navigation, export and archive from the title, Resume from an open project, draft persistence after reload, failed Resume, No project, and changes arriving through a stream or refresh.
- For server coverage, run the session, archive, scheduler, restart, machine route and MCP suites with `CODEAI_MAX_CONCURRENT_RUNS=2`, the concurrency used by the queue fixtures.

All 350 focused unit and integration checks and 41 production Chrome cases passed. TypeScript and the isolated production build passed. Desktop light and phone dark screenshots were inspected. A delayed Resume regression reproduced on the preceding build and passed on the final build. Paired-machine behavior was exercised through the authenticated executor routes.

On November 29, the running installation contained Bench. Browser checks reproduced clipping in More at 390 × 667 and a missing button for older attached executors. The follow-up groups Bench, Archive and Export above settings and explains when Bench is disabled. Ten focused Chrome cases, TypeScript and the isolated production build passed. The menu follow-up takes effect after the next rebuild.

The title-menu follow-up adds **Session actions** beside the conversation title. Its desktop and
phone journeys check placement, keyboard focus, and draft recovery after Bench and Resume.
The export check reads the downloaded conversation ID, and the archive check verifies the same
session reached the archive. All 31 focused unit checks and 20 Chrome cases passed, along with
TypeScript and an isolated production build.

The project-header follow-up lists benched sessions above the project archive and shows their
count in the desktop header. The phone session dropdown includes the same list, even in a
project with no active conversation. All 45 focused unit checks and 30 Chrome cases passed,
including project and machine scoping, offline display, retry and draft recovery. TypeScript,
the isolated build and independent review passed.
