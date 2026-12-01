# Story 160 — Archive and restore projects

**Status:** Shipped · **Type:** Full-stack · **Depends on:** [Arena project actions](STORY-20261104-arena-project-actions.md)

## Motivation

Finished projects take up space in the [Arena](../docs/vision.md). People need a way to put them away and bring them back with their conversations and repositories together.

## Current behavior (where the code is)

- The [project store](../src/server/storage/sessionStore.ts#L345) owns revisioned project records and publishes changes to the workspace.
- The [project actions](../src/features/projects/ProjectActions.tsx#L10) and [management dialog](../src/features/projects/ProjectManagementDialog.tsx#L15) handle naming and deletion on the owning machine.
- [Arena](../src/features/arena/Arena.tsx#L143) groups active work by project and offers a separate archive for conversations.

## Behavior

Archive and Restore set the desired state through the existing project PATCH route on the owning
machine. Active views filter the project and its session group together. The complete machine
catalog still serves direct links, Inbox, retained drafts and MCP reads. A draft already targeting
an archived project keeps that selection.

Each archive or restore atomically updates a file under `session-store-v2/project-archives/`.
The public revision adds the number of archive changes to the version-1 project revision. A
rename or repository edit made during a managed rollback still invalidates stale requests after
upgrading. Workspace subscribers receive changes from the running app and from saved files.

## Acceptance criteria

- [x] Archive a project from its Arena actions or workspace picker. Active lists, counts and project choices reflect the change across reloads.
- [x] Restore from Arena’s Archived tab, including for an empty project. Preserve identity, repositories, logo and each conversation’s own state. Existing links, drafts, ongoing work and Inbox remain usable.
- [x] Apply changes on the owning machine, with durable atomic writes, stale-revision recovery and offline feedback. A managed rollback can read the original version-1 project file.

## How to verify

All 135 focused Vitest checks, TypeScript and the isolated production build passed. All 37
Chrome cases in `project-management`, `arena-projects` and `arena-archive` passed. The archive
round trip covered both themes at 390px and 1440px with a draft, a reload and the original
session link. Screenshot inspection confirmed readable names and restore controls at both sizes.
Additional cases covered conflicts, another open tab and offline transitions on a simulated
attached machine. Independent review confirmed the fixes for rollback revisions, file watching,
workspace catalog retention and immersive selection.
