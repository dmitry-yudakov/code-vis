# Story 159 — Continue a conversation in a worktree and show worktrees in Arena

**Status:** Implemented · **Type:** Full-stack · **Depends on:** [Session worktrees](STORY-20261005-session-worktrees.md), [worktree admission during Local turns](STORY-20261008-create-worktrees-during-turns.md), [Arena project workspaces](STORY-20261115-project-workspace.md)

## Motivation

A small fix in the main checkout can grow into a separate line of development. The user wants
CodeAI to show the directory where that conversation is working. If an agent starts in the
project checkout and adopts another worktree, Files, Changes and Git actions must follow it.
The user and agent decide how to handle any edits already made in either directory.
Long-lived worktrees should also be as easy to find and start work in as the separate project
folders they use today. This extends the [Arena vision](../docs/vision.md#the-arena).

## Starting point

- [Managed creation](../src/server/repository/managedWorktrees.ts#L537) allocates both a worktree
  and a new session. Its [journal](../src/server/repository/managedWorktrees.ts#L26) ties the
  generated branch to that session. [Recovery](../src/server/storage/sessionStore.ts#L866)
  treats a saved session with different bindings as a conflict.
- [Turn submission](../src/server/conversation/submitMessage.ts#L98) resolves the saved primary
  checkout. Queue recovery, the provider working directory and the turn's checkpoint depend on
  that checkout. [Undo](../src/app/api/agent/undo/route.ts#L29) checks session and checkout identity.
- [The session workspace](../src/features/shell/AppShell.tsx#L277) resolves repository views
  from saved bindings and local checkout selection. A shell process can work elsewhere without
  updating either. [Files and Git actions](../src/features/repository/RepositoryPanel.tsx#L56)
  receive a checkout ID from the shell.
- [Claude launch](../src/server/agents/claudeInvocation.ts#L16) and
  [Codex launch](../src/server/agents/codexProcessRunner.ts#L1077) have distinct tool policies.
  The [conversation prompt](../src/server/conversation/prompt.ts#L61) describes the active mode.
- [Arena groups](../src/features/arena/arenaModel.ts#L189) collect active and benched sessions
  under each project. [Header actions](../src/features/arena/Arena.tsx#L270) use the project
  ID. [New session](../src/features/session-launch/sessionLaunch.ts#L76) drops a checkout
  selection when a project is supplied.

## Continue in a worktree

1. Offer **Use worktree…** on the open session. Give the acting agent a session-scoped
   `use_worktree` tool to set the session's working directory. Accept an eligible existing
   checkout by ID or a worktree directory created during the conversation, including one created
   by the agent with Git. Resolve the directory on the executing machine, verify that it is a
   worktree of the bound repository and that CodeAI can access it, then bind its canonical
   checkout ID. For an agent-created worktree, register its existing directory, Git metadata
   and reverse linkage under the same verification used for Git actions. Preserve its current
   branch or detached HEAD. Offer managed creation as a shortcut for a new destination.
   Supply eligible names and IDs to the agent. The host supplies session, project and run
   identity and rechecks the selection. Teach agents to use the tool when work should continue
   there. A shell command, a branch switch or a temporary subagent working directory has no
   authority to change the binding.
2. The tool requests a handoff. Its receipt says **requested** until the host actually switches.
   Apply the current mode's permissions. Ask/Plan can suggest the session action. Advertise the
   tool only where the provider adapter can deliver it. Tool-free background tasks stay tool-free.
   The direct user action works independently of the provider.
3. Finish the source turn and checkpoint before changing the binding. The agent can leave its
   next step with the request. After a successful switch, resume that work in the destination
   without requiring the user to repeat the instruction. A direct switch from an idle session
   leaves it idle. Serialize the handoff against new sends and automatic archive. An already
   accepted queued or suspended turn keeps its original checkout and has to finish or be cancelled
   before the switch. Show the blocker and allow retry.
4. Selecting an existing directory changes the session binding only. Both directories may
   contain staged, unstaged or untracked work. Leave their files, indexes and branches exactly
   as found. Any transfer of edits is a separate action agreed in the conversation. Managed
   creation retains its committed-HEAD baseline.
5. Reuse managed creation, checkout-family admission and verified linkage. Give worktree creation
   and attachment separate identities so attaching an existing session never creates a placeholder
   conversation. Keep the session ID, URL, project, messages, participants, canvas and draft.
   Begin fresh provider contexts in the new checkout with the canonical conversation history
   available. Publish the binding to open session views. Files, file search, diffs, status,
   history, staging, commits, branch switching and push all use the same target checkout and its
   existing operation permissions. Discard in-flight source reads and stale actions on a switch.
   If the destination becomes unavailable, show its name and the error. Never retry a read or
   mutation in the project directory. Scheduling and new Undo checkpoints use the new binding. Clear a
   source-file reference from the composer and keep its draft text. Historical references retain
   their checkout IDs. Disable Undo for a source checkpoint after the switch and name its checkout.
6. Make **New session → Create a worktree** a shortcut through the same worktree creation and
   binding operation, with a new conversation and the existing committed-HEAD default. Worktree
   names are display metadata. Git branch and checkout identity are separate. Existing generated
   worktrees get a readable branch or short-ID fallback.

Persist the request before Git mutation. Check expected source binding and target identity under
the session and checkout locks, then publish the new binding only after the target is ready.
Cancellation before the switch leaves the session at the source. If creation or saving fails,
retain the destination and request for inspection or retry. Replaying a request after a crash,
including after the binding was saved, must reuse the same destination and avoid duplicate
sessions and continuation messages. Preserve existing journal replay for old sessions.

## Arena view

Add a device-local **Show worktrees separately** option to Arena's Active tab. With it off,
use today's project grouping. With it on, the project tile keeps its name, such as **Bookinggood**.
Sibling tiles use **Bookinggood · Worktree calendar-sync** and the same project logo. Show the
live branch as secondary information when it differs from the worktree name.

Group by machine, project and checkout identity. Include the owning project ID in the executor's
worktree listing, using the creation record for existing worktrees. Two projects may share a source
checkout. Validate tile actions against the registered owner. Two sessions sharing a worktree appear together.
A project keeps its place in the saved project order, with its worktrees beside it. Include a
registered project worktree with zero active sessions so someone can start or resume long-lived
work there. Keep benched sessions with their checkout and archives in the existing archive view.
Repository-free and multi-repository sessions retain their project grouping. Separate clones
already configured as projects keep their explicit identities.

A worktree tile opens Files and Changes for that checkout. **New session** on it preselects
that exact checkout within the parent project. The source tile starts work in the project
checkout. Renaming a project or changing its logo updates every tile. A missing worktree can
still show its conversations, with the checkout marked unavailable. An unavailable or older
executor must never turn a worktree-targeted launch into a launch in the source directory.

## Acceptance criteria and verification

- [x] A restored worktree session ignores a stale project checkout selection before its first
      status request. Files and Changes use its bound checkout. Changing the primary repository
      moves a session view that was following the old primary to the new one.
- [x] Starting in a worktree and moving an existing conversation to a new one use the same
      baseline and admission rules. Only the former creates a conversation.
- [x] From a real Claude and a real Codex writing turn, request a worktree, complete the source
      turn and write a marker in the destination. Verify its location, one continuation, URL,
      conversation history, Files, Changes and Undo. Select an existing worktree by its advertised
      name and ID in a second session. Verify Ask/Plan and ordinary shell use.
- [x] In a session started in the project directory, have the agent create and adopt a linked
      worktree. Give both directories a different edit to the same file and a unique untracked
      file. Switching alone preserves both indexes and both working directories. Files, diff and
      history show the worktree. Stage and commit from Changes and verify only the worktree's
      index and branch advance. Reload the session and open the project separately to verify
      their respective roots. Repeat with a delayed source response and a missing destination.
- [x] Test busy, cancelled, invalid-target and crash/retry paths before and after the binding save.
      An old pending turn or Undo cannot operate on the new checkout by accident.
- [x] In Arena, toggle grouping, reload, open checkout-specific Files and create a session in
      an empty worktree tile. Verify its first turn runs there. Exercise two sessions sharing
      one worktree, bench/resume, a renamed project, an offline executor and a same-named worktree
      on another machine. Switching the option off restores the original project order.
- [x] Extend the [worktree](../test/sessionWorktrees.test.ts), [Arena model](../test/arenaModel.test.ts)
      and [browser journeys](../e2e/session-worktrees.spec.ts). Run focused tests, TypeScript and
      the production-browser journeys for both entry points.

### Verification

Real, signed-in Claude 2.1.325 and Codex 0.172.0 each requested a named worktree in a disposable
repository. Each run passed through normal approvals, continued once in the same conversation and
wrote its marker only in the destination. Each source and destination had its own checkpoint.

Real-Git tests cover branch and detached-HEAD adoption, dirty indexes and working directories,
checked-out branch and commit isolation, request replay and recovery on either side of the
binding save. Provider transport tests cover root and child calls, permission decisions, read-only
modes, interrupted source checkpoints and fresh destination history. Removing or corrupting
registration prevents Files, Changes, queued turns and new agent turns from reopening an ordinary
checkout at the same path. A stale browser cannot stage, unstage, commit, switch branches or push
to the source after another device switches the session.

The browser journeys cover restored and live worktree sessions, retained draft text, cleared source
file context, source Undo, grouped and separate Arena views, shared and empty worktrees, targeted
session launch and attached-machine catalogs.

The isolated production build and 50 Chrome cases passed. The full unit suite also reported three
visual assertions that reproduce on the preceding commit. They concern CSS color literals, the
font loader and the list of animations.

## Follow-up — Close a worktree tile in Arena

**Status:** Shipped

Arena previously used one availability label for a missing checkout, a rejected checkout and a
stale overview. A user who wants to tidy the list may have local edits in any of those worktrees.
Closing a tile is a reversible view preference, including when Git cannot inspect it.

### Where the code is

- [Arena headers](../src/features/arena/Arena.tsx#L269) own the worktree status and tile actions.
- [Checkout grouping](../src/features/arena/arenaModel.ts#L44) already knows the owning project,
  active and benched sessions, and session-only entries missing from the catalog.
- [Checkout discovery](../src/server/repository/checkoutRegistry.ts#L95) supplies a reason when
  verification of a registered worktree fails.

### Acceptance criteria

- [x] An unavailable tile exposes the executor's reason or explains a missing catalog entry.
      An offline machine or stale overview identifies the connection issue.
- [x] **Close in Arena** hides one tile on this device. Its active and benched sessions stay in
      their original order under the project and keep their original checkout and drafts.
      Closing and reopening issue no repository or session mutations.
- [x] The project's **Closed worktrees** list reopens the tile, including an empty tile. The
      preference survives a reload and is scoped to the machine, project and worktree IDs.

### How to verify

In Arena's separate worktree view, close an unavailable tile, reload and reopen it from the
project. Check its availability details, its sessions and a draft before and after the round trip.

The 103 focused Arena model and worktree unit tests and 19 Chrome cases in
`arena-project-tiles.spec.ts` and `session-worktrees.spec.ts` passed. A real Git fixture retained
its branch tip, index, working copy, untracked and ignored files across close, reload and reopen.
The browser sent zero API mutations during those actions. TypeScript, the isolated production
build and independent review also passed.

## Follow-up — Rename a worktree in Arena

**Status:** Shipped

A generated heading such as **Worktree e1344684** gives little indication of what a benched
conversation will return to. A user can give that checkout a lasting name such as
**Architecture Change Atlas**.

### Where the code is

- The [Arena tile menu](../src/features/arena/Arena.tsx#L351) opens the editor for the selected worktree.
- The [rename operation](../src/server/storage/sessionStore.ts#L475) checks project ownership and
  the last assigned name before saving. The [checkout summary](../src/server/repository/managedWorktrees.ts#L392)
  supplies that name to Arena, the workspace and worktree pickers.

### Acceptance criteria

- [x] **Rename worktree** opens with the current worktree name. Enter saves a trimmed name of
      up to 100 characters. Cancel discards the edit. A failed save keeps the draft for retry.
- [x] A saved name appears in Arena and worktree selection and survives reload, closing and
      reopening a tile. Active, benched and empty worktrees use the same name.
- [x] Rename addresses the owning machine, project and registered worktree. Concurrent edits
      report the newer name for review, and a repeated successful save is idempotent.
- [x] Preserve the directory, branch, checkout ID, session bindings and original creation receipt,
      including for generated worktrees created before naming was available.

### How to verify

Rename a generated worktree with a benched session in Arena. Reload, reopen its menu and open
the checkout. Check the visible name, branch, session and checkout URL. Run the real-Git worktree
tests and focused Arena browser journeys.

All 194 focused unit tests, 50 Chrome cases, TypeScript, the isolated production build and
independent review passed. Two browser contexts exercised a conflicting rename and verified the
new label in an already-open file through a dropped overview connection. A phone-width case
checked routing to an attached executor. Real-Git tests covered a symlinked data directory,
creation replay, concurrent renames and an unavailable checkout.

One additional Arena shortcut test timed out on both the previous build and the changed build.
Its fixture creates a project without a repository and then tries to start a first message,
which requires a primary repository.
