# Architecture — CodeAI

**Scope:** the Next.js application at the repository root and its optional Electron client. The
superseded Socket.IO analyzer, React Flow client, and VS Code extension are archived and documented separately in
[legacy/docs/architecture.md](../legacy/docs/architecture.md); nothing here imports them.

---

## Development principles

Use these principles when making architectural choices. Concrete workload limits and verification
belong in the affected story and tests; this document owns the shared reasoning.

1. **Define the user outcome first.** State what must remain usable during normal operation,
   overload, and recovery. Bounded memory or safe rejection alone does not prove a feature works.
2. **Trace the complete affected path.** Inspect producers, transformations, queues, persistence,
   transport, consumers, and recovery as relevant. Check prior fixes and preserve the behavior they
   protect. A local change must satisfy the contracts on both sides of its boundary.
3. **Give every limit an explicit contract.** Name its owner, units, scope, and behavior when
   reached. Distinguish individual messages, retained history, pending memory, cumulative output,
   and duration. Bound pending work without imposing an accidental lifetime limit on valid work.
4. **Separate replaceable state from required events.** New snapshots can supersede pending
   snapshots of the same state; approval and terminal semantics must survive. Keep one authoritative
   owner for each state and lifecycle. A presentation or transport failure must not release a run's
   execution ownership or turn a retry into duplicate work.
5. **Test progress alongside failure containment.** For affected boundaries, prove that supported
   work reaches its user as well as that failure preserves data and ownership. Include realistic
   bursts and recovery when relevant, using the actual producer/consumer path at the boundary where
   the behavior emerges. Do not require delivery to an indefinitely non-consuming client.
6. **Make incident lessons executable.** Reproduce bugs with regression tests that fail before
   the fix, retain the reason for earlier fixes, and review the user outcome as well as local code.
   Report what verification actually covered and any remaining gaps.
7. **Keep everyday screens clear and light.** Reserve prominent buttons for frequent actions.
   Put rarely used actions in the menu for the item they affect. In Arena, **New session** stays
   visible on each worktree tile, and **Close in Arena** lives in that tile’s project menu.

These principles apply the repository-first guidance in
[OpenAI's harness engineering](https://openai.com/index/harness-engineering/) and the incremental,
end-to-end verification guidance in
[Anthropic's long-running agent harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents).
Keep changes simple and focused; add a check or abstraction when a concrete failure justifies it.

## Shape

Story 92 adds session-owned Local worktrees in `src/server/repository/managedWorktrees.ts`.
The strict creation request names a checkout mode and UUID, never a path or Git arguments.
Story 98 reserves one executing-machine creation/reconciliation operation, excluding competing
creation and maintenance, then grants exclusive source/common-Git and destination scopes against
live turns, Git reads and Undo. Fresh journal membership includes managed siblings; bounded
contained-metadata validation proves ordinary checkouts independent. Unregistered linked or
redirected metadata and unseen checkout scopes are conservatively excluded without trusting their
Git pointers. Story 105 allows existing Local turns at exact, freshly verified source and ready
sibling roots, plus explicitly read-only Git/helper mounts, during scope acquisition. Writing
Docker turns and writable common-metadata leases remain incompatible. Undo, nested/enclosing or
unproved scopes, and competing maintenance/creation still exclude admission; new affected turns
wait through persistence. Source identity, contained metadata, strict configuration and destination
linkage are checked again at mutation boundaries. Unrelated proved checkouts remain usable.
Ownership covers bounded offline preflight, an immutable durable intent, Git creation/materialization,
session save, and confirmed helper cleanup.
Busy HTTP 409 responses identify the executing machine and bounded blocker sessions; desktop,
Arena and VR retain choices and request identity for explicit Retry. `<dataDir>/worktrees/` holds
the private allowlist and recovery facts; `CODEAI_WORKTREES_ROOT/<worktreeId>` holds committed files.
Source files/index remain untouched. Failed saves retain the intent and created branch/worktree;
matching retries or startup checkout admission finish that session, while ambiguous partial states
stay unavailable without keeping unrelated checkouts locked. Intents and saved sessions share the
1,000-session bound. Reconciliation never force-removes, resets, or recursively deletes Git state.

`CheckoutRegistry` retains ordinary bounded discovery and path-hash ids, adding only recorded managed
checkouts outside its root. Each use rechecks canonical parents and bidirectional Git linkage;
provider execution, Git reads, and Undo use the executing worktree. Model accumulation stays keyed
by executing checkout path, with no new portable repository identity. Format 10 carries public
worktree provenance without private paths. Project bindings stay on the source, managed session
bindings are fixed, and New chat/Local continuation shares the exact worktree with fresh provider
sessions. Self-project/report access still tests the project’s original binding, and managed rebuild
still builds the installation. Archive and Restore retain all resources. After Docker provisioning,
verified managed helpers read the journal-authorized common Git directory read-only. Alongside an
existing Local source writer they pin its verified directory descriptor through a temporary local
Docker volume; otherwise they retain the direct bind and metadata lease. Container and volume
removal must be confirmed before releasing the descriptor/readers, and startup reconciliation
removes orphan pins after their helpers. Local checkpoints, turns and creation recovery remain
independent of the source task; there is no host-Git fallback. Docker provider workers retain their
direct mounts and source-writer exclusion.

Story 57 adds an opt-in Docker transport in `src/server/execution/`; its release verification is
tracked in [docker-execution.md](docker-execution.md). Version 4 session records persist Local/Docker
execution, migrating active and archived version 3 records to Local without changing revisions.
Provider protocol parsers, conversation orchestration, canonical records, device authorization,
and checkout scheduling remain on the host. Worker stdio replaces the local process transport.
Docker workers, credential-free Git readers and egress gateways have
separate roles and ownership labels. Setup/turn/cleanup use the same exclusive session lease.
Workers bind the whole selected checkout directly, read-only for Ask/Plan and writable for Agent.
Dependency installs and build outputs are checkout changes; no nested mounts hide repository paths.
New participants share a persistent Docker home per installation/provider. Existing participant
volumes retain their history in place. A short Docker home-admission lease coordinates worker
creation across processes; interactive login retains it and refuses mounted homes, while ordinary
turns release it after mounting and can run concurrently. Legacy cleanup never names shared homes.
No provider files are read or copied by CodeAI. npm downloads use disposable worker scratch.
Public health keeps the Local `providers` fields and adds execution-scoped capability health;
provider authentication is checked in the addressed worker before any prompt. Short provider-name
login commands work before any session exists. Conversations expose execution explicitly and offer
continuation through `POST /api/sessions` with `sourceSessionId` and the target execution. The server
copies only project/repository bindings into a fresh session, checking the source revision after
Docker validation; the device initializes an editable recap without sending a turn.
The Machine settings dialog's Docker toggle writes only a boolean through the device-authorized, same-origin
`PATCH /api/execution/docker`. The private `docker/settings.json` record in the data directory
overrides the environment default on every config read, so new requests see changes without a
restart. Accepted turns retain their original configuration. Provisioning and login remain terminal
operations; the browser cannot alter the container profile.
Story 67 lets an installation change the CLI versions in its recorded image
(`dockerUpgrade.ts`): a candidate under its own tag is built and checked offline in new network-less,
mount-less containers, then switched in by replacing only the image ID in `profile.json` under the
provider's login hold. `docker/versions.json` describes the recorded image's CLI versions, the
version each update replaced, and its own Codex `model/list`; a record for another image is stale
and is read again from the image. Arena reads `GET /api/execution/docker/versions` (recorded
versions and npm's `latest`, looked up on request and kept for an hour) and starts an update with
a device-authorized, exact-origin `POST` naming only a provider and `latest` or `previous`. The
server resolves the version and runs one update at a time in-process; the browser polls it.

The root package is a single Next.js 16 App Router application. The optional Electron package
under `desktop/` loads it from an existing origin and keeps the desktop profile in OS user data.
The server owns projects, sessions, provider execution and device authorization. The renderer
uses the web app's same-origin API through the normal CodeAI connection and pairing flow.
Route handlers under `src/app/api/` are the only server surface; they spawn local agent CLIs as
child processes and read the selected repository with fixed git invocations.

```text
browser (src/features/**, server snapshots + device-only React state)
   │  paired HTTPS + HttpOnly device credential (remote mode)
   │  fetch / NDJSON stream
   ▼
device authorization at every route handler (src/server/devices)
   │
   ▼
route domain operations (src/app/api/**)
   │
   ├── src/server/repository   checkout discovery, fixed read-only git reads, guarded push, bounded context files
   ├── src/server/storage      durable projects/sessions, writer lock, per-run attachment directories
   ├── src/server/runs         bounded scheduler, checkout locks, run registry, permission brokers
   ├── src/server/agents       provider policy → claude / codex app-server child
   └── src/server/machines     bounded registry + allowlisted same-origin gateway
              │               opaque bearer over separately trusted HTTPS
              ▼
       attached CodeAI executor route handlers (never its transitive registry)
              │
              └── its own storage, repository, scheduler, policy, and provider process
                                     │
                                     ▼
                          local agent CLI, user's own login
```

`src/shared/` holds everything that crosses the boundary — wire schemas, limits, participant
helpers, plan delimiters, and types. It must stay free of Node and DOM dependencies.

## Client/server split

The browser owns presentation and device selection. The server owns session content and
capability.

| Concern | Owner |
|---|---|
| Transcript, Mermaid artifacts, marks, pins, roster | Host session store |
| Screen, focused conversation, executing machine and empty-workspace project | Browser URL |
| Focused canvas, next recipient/mode, drafts and Flat/Spatial view | Browser tab state |
| Panel layout and appearance | Browser device state |
| Transient XR state | Browser memory |
| Last mode, general new-session machine, new-session provider, and each provider's last model and effort | Versioned browser device state |
| Provider session ids and transcript cursors | Private fields in the host store |
| Projects, session membership, repository bindings | Host store |
| Arena session summaries and run attention | Derived server snapshots |
| Attached executor identity, credential, and cached Arena projection | Home machine registry |
| Arena finished-item read markers | Versioned browser device state |
| Checkout discovery and opaque checkout ids | Server |
| Provider executable, tool list, allowlist, sandbox, model flags | Server |
| Mode selection (`ask` / `plan` / `agent` / `edits` / `auto` / `full`) | Browser names it, server resolves it |
| Security level (`guarded` / `native`) | Server-owned, machine-set, fixed for the process; Ask/Plan and Docker remain Guarded |
| Model and effort for a turn | The browser names one of the machine's choices, and the server resolves it |
| Global instructions | The browser names a provider's switch on this machine and a new session's choice; the server resolves the file, its text, and every Docker bind |
| Pairing challenges and device credential digests | Separate host device-auth record |
| Machine challenge and inbound credential digests | Separate executor machine-auth record |

The browser can name a supported mode and, optionally, a model and an effort, a new session's
global-instructions choice, and this machine's switch for a provider, and nothing else. An
unknown mode is a 400, and a mode the addressed provider does not advertise is a 409. The model and effort must come from the choices the executing
machine lists in `ProviderHealth` for the addressed provider (`models`, each with its `efforts`, and
`efforts` for the Default model); anything else is a 400 before the turn is reserved. Claude's
choices are a fixed alias list (Docker Claude included), Codex's come from App Server's
`model/list`, and Docker Codex offers its recorded worker's own `model/list` from
`docker/versions.json`, or else what the machine's local Codex lists. The choice is device state kept per agent in the device
workspace, like mode. A new session and a new agent start at the device's last mode and its last
choice for their provider (`code-ai:device:v1:preferences`) and keep them as their own.
The same device record remembers the provider and explicit role choice for later participants and
session setup. New-session drafts capture that role and send it through the existing creation
contract, including exact retries and CodeAI setup. Existing participants' roles remain server-owned.
Local sessions can inherit Auto when the provider advertises it, and a Docker session never
inherits Agent or Auto. Accept edits and Full access stay within their session. The server still
validates whatever the browser sends. Default sends no override, so the provider session keeps whatever model and
effort it last used, and `CODEAI_*_MODEL` still applies when it is set. This is why the client never
sends flags, prompts-with-tools, or paths outside the selected repository: every one of those is
derived server-side from `src/server/config.ts` plus the resolved policy in
`src/server/agents/agentPolicy.ts`.

The user's global instructions follow the same rule. `src/server/agents/globalInstructions.ts`
resolves the file each provider itself reads and reads it whole or not at all
(`src/server/boundedTextFile.ts`: a regular UTF-8 file of at most 32 KiB, read from one handle).
`resolveUserPath` follows the user's own links but refuses one that lives under the repositories
root or a temp directory, where a turn could repoint it, and any path that ends in a provider
folder's private files. For a file that lies where a turn can write, the read then proves, from the
kernel's name for the open handle, that it holds the resolved file; where a system cannot, such a
file is not read. For every turn
`conversationService` resolves the effective choice (`effectiveInstructions` in
`src/shared/globalInstructions.ts`: the session's `instructions`, else the machine's switch in
`<dataDir>/instructions/settings.json`, and always on for local Codex, which loads its own file) and
hands the runner the text as `AgentProcessRun.globalInstructions`. Claude gets it framed as
`--append-system-prompt`, and Docker Codex inside `developerInstructions`; local Codex gets nothing
from CodeAI. `GET`/`PATCH /api/instructions` serve the Arena's view and switches to the home
machine's own devices and are not part of the executor gateway; health carries each provider's
switch and whether a file is there (`MachineInstructions`), which is what the line under the
composer reads. A Docker turn whose choice is on
also binds an allowlist of the provider folder read-only (`src/server/execution/dockerCustomizations.ts`).
Instructions are guidance, never a boundary: no mode, sandbox, or approval depends on them.

## Browser snapshots and device state

The public client routes share `src/app/(shell)/layout.tsx`, which owns one persistent `AppShell`
across client transitions. The shell derives its top-level destination from the pathname: `/` is
the focused workspace, `/arena` is Active, `/arena/inbox` is Inbox, and `/arena/archived` is the
recoverable archive. Workspace URLs select `/?session=<uuid>`, with `&machine=<uuid>` only for an
attached executor; omission always names the serving host. The saved session supplies its project.
`/?project=<uuid>` and `/?project=none` explicitly select an empty workspace. `workspaceLocation.ts`
validates and builds these destinations. One URL-to-workspace resolver gates initial catalog
reconciliation and ignores abandoned requests. Explicit open/create actions push URLs; close/archive
replaces the destination with its surviving neighbour or empty project. Unqualified `/` retains the
old fallback once, then replaces itself with the resolved identity. No draft or geometry enters URLs.
Query-only changes use Next's integrated native history API; pathname transitions use client routing.

Arena project names link to the explicit project workspace, including projects with no
sessions. That workspace browses the project's bound repositories through the same Files, Git
changes/history and tabbed file views as conversations. It selects no conversation and creates none
until requested. Its transient pane layout and file tabs reset together when the machine/project
scope changes; conversation layouts and drafts keep their existing owners. Clicking the logo or
placeholder edits its image; the title and logo remain separate controls.

`useRepositoryFileWorkspace` owns file tabs and their context exclusions above the composer and
Send. A conversation with no file workspace can seed the project's active tab once, using a fresh
viewer identity; subsequent navigation retains independent tabs and re-reads content. Send captures
one optional `activeFile` reference before asynchronous evidence preparation. Its strict shared
schema carries only checkout id, canonical relative path and file/diff view. The message route
checks session/host bindings (Docker permits only its mounted primary repository), and format 16
persists the reference for exact replay and historical context. Prompt construction resolves local
repository roots server-side and supplies a conditional-read hint, or explicit absence, without
reading or copying the active file. A missing reference target does not prevent a turn. Removing
context affects later sends; it cannot erase information from earlier provider turns.

`useWorkspaceViews` restores the tab's `sessionStorage` workspace first. Its existing `localStorage`
record remains a migration/new-tab seed and best-effort mirror; mounted tabs never reread another
tab's workspace. Tab drafts therefore survive ordinary reload without competing browser-tab writes.
Desktop draft subscriptions update only the composer and empty-conversation starters; Send reads
the canonical workspace reference synchronously. Draft-only saves follow 250 ms of inactivity and
flush on page hiding, unmount, or another workspace change. Metadata changes still render the shell
and save immediately; immersive controls retain their shared reactive draft.
Whether they survive browser closure depends on the browser's session restoration; conversation
identity is independently recoverable from the URL. Per-view panel layout and execution/theme
preferences retain their existing device storage. Project removal carries a retained draft into the
same machine's No project scope without copying state between machines.

Conversation activation (focus, visibility and page restoration, debounced for 150 ms) fetches the
named session and uses existing targeted run discovery. Background snapshots skip locally owned
sends/streams/reconnections and are discarded if navigation or the loaded session changed during
the read. Failures retain content with Retry; unavailable destinations offer Arena/Archive recovery.

`WorkspaceTabs` lives inside that shell's title bar. It clips overflowing views and keeps the selected
tab in view on focus or resize; `SessionPicker` provides the scoped native **All sessions** list for
closed and overflow views. Closing a view changes only the device workspace, using the same neighbour
selection and live-turn protection as keyboard Delete; it does not archive or delete a session.

`src/features/conversation/sessionStore.ts` contains pure snapshot/canvas/export helpers. It
does not persist conversation content. `AppShell` lists compact summaries by project (or **No
project**) with `GET /api/sessions?view=summary` and loads only the selected conversation through
`GET /api/sessions/[sessionId]?view=recent`. The selected page can render before the list finishes.
Pages contain at most 20 messages and 64 KiB of serialized UTF-8 message data; individual previews
are at most 24 KiB. Session metadata and known canvas ids are separate from that message budget.
`SessionPage.history` explicitly identifies the earlier-message cursor and deferred message/canvas
content. Older pages use stable exclusive message ids and prepend without moving the reading
anchor. Saved message details (`view=message&messageId=…`) and canvases (`view=canvas`) load on demand.
Recent refreshes preserve overlapping loaded history and newer live activity. After a long absence,
a disjoint recent window replaces the old window and retains its own cursor, so intervening history
remains reachable. Failed page/detail reads retain the conversation and draft with Retry.
The original complete GET stays authoritative for uncertain-send reconciliation and full export;
entering immersive history explicitly loads that selected complete transcript for its existing
scrolling controls. Partial snapshots are never persisted or exported as complete records.
Annotation, sketch, pin, roster, and main-agent operations use dedicated routes. Stale overwrite
revisions return 409 and trigger a refetch instead of silently replacing another client's work.

The Arena subscribes to `GET /api/arena` with `Accept: application/x-ndjson`, receiving an initial
snapshot and subsequent changed snapshots. One process-wide local snapshot owner serves browser
tabs and directly attached homes; one home aggregate shares one upstream subscription to
`/api/machine/snapshot` per attached executor. Ordinary JSON GETs remain available for explicit
refresh, including their existing 1.5-second remote-read timeout. Snapshots carry separate active
and archived card summaries, a latest-message excerpt capped at 600 UTF-16 characters per session
(Markdown text blocks only for replies; code/diagram blocks and attachments are excluded), safe pending-permission details,
and brief terminal run outcomes, never full transcripts or private provider-session handles. A
validated projection is cached in the home registry; failure produces cached Offline cards with
live runs and actions removed. The browser derives cross-machine card and Inbox presentation,
stores only bounded finished-item read ids under `code-ai:device:v1:arena`, and cannot dismiss a
live permission locally. Revisioned archive/restore routes reject every live run reservation,
including the pre-activation interval hidden from normal discovery.

The browser's `useArena` owner retains each machine's Active project and session positions from
its first snapshot until page reload. Later snapshots append new identities and update current
content in place; navigation, refresh and reconnect preserve positions, including returning sessions.
Inbox priority and immersive grouping keep their existing ordering. Desktop Archived sorts across
machines and projects by archive time, groups by the browser's local calendar day, and initially
shows the latest 40 sessions. Show older sessions reveals another 40 without changing stored records.

Active session status distinguishes blue Running, green Ready for one hour after a successful
reply's `createdAt`, and neutral Idle afterward. A local minute clock and browser activation age
the cue without polling the server; metadata edits and read state do not reset it. Live runs,
failures and Offline still take precedence. Saved summaries include the latest turn's optional
`lastActivity.runId`, so completion attention keeps its identity after the five-minute run registry
expires or restarts. Older summaries use the reply's message id, matched to a recent run by its
execution interval. A completion becomes read only through an explicit Inbox action or when its
successful reply has loaded in the visible conversation on a visible browser tab. Device read ids
are capped at 20,000 and pruned to current active/archived attention on acknowledgment, covering
the supported home and eight attached executors without reviving notices during normal use.

Desktop Active sessions can also use full-width wrapping project panels, with up to three
populated panels per row sharing spare width and empty projects in compact rows. Session
tiles wrap inside each project, with machine boundaries and project order retained. Layout is
optional device state; quick-reply text and captured uncertain-delivery UUID/mode/model/recipient survive reload in
tab-local `sessionStorage`. Canonical histories and previews are never saved there. The shell owns
these drafts independently of navigation. Each tile subscribes only to its own draft. Text saves coalesce for 150 ms, with synchronous
flush on send, visibility/page exit and teardown; delivery identities always save immediately.
Quick replies fetch only the target session on Send, reuse background launch delivery against that
existing session, and detach its response after
acceptance. Frozen retries first reconcile the original message identity even if provider readiness
changed; fresh online status and current capabilities gate any new POST. Approvals use the existing
shared permission owner. Old executors without main-agent metadata retain navigation but require
opening the conversation to reply. Token deltas still do not rebuild the overview.

Tile inputs also accept clipboard images through the conversation composer's paste filter and
bounded image preparation. Prepared pixels and removable thumbnails stay in shell memory per
machine/session; they never enter tab storage. Preparation blocks sending until all active pastes
finish, and image-only messages use the shared fallback instruction. Accepted delivery clears the
images; rejection or uncertain delivery retains them. Frozen delivery persists only an image count:
after reload, canonical acceptance can still be checked, but a missing image prevents retransmission
with incomplete evidence.

Story 151 adds a grant-authenticated private `/api/integrations/mcp` bridge for the serving
machine only. The stdio SDK adapter imports shared schemas and a thin HTTP client, never server
storage, providers or a scheduler. Explicit public projections and bounded pinned listings reuse
the canonical store; subscriptions share `workspaceFeeds().executor`. Grant scopes are rechecked
at dispatch, mutation boundaries and five-second subscription heartbeats. Creation/worktree intents
and accepted user messages retain private full-payload fingerprints at format 18 for exact retries;
ordinary browser requests cannot supply those fields. Session actions reuse the existing creation,
archive, participant and submission owners. The external host owns inference, polling/notifications
and user communication; stopping it never releases CodeAI run ownership. See [MCP setup](mcp.md).

Story 147 adds a shell-owned Observer dialog under More. Live counts reuse Arena observations and
its aging clock. The personal-device-only `POST /api/observer` takes a question and bounded
disposable history, obtains authoritative shared snapshots server-side, and runs isolated, tool-free
Local provider inference with purpose `observer`. One process slot admits up to two sequential
inferences within a 60-second deadline: the first can request one validated session read, then the
second answers from bounded recent saved text. Context is bounded below 64 KiB UTF-8, excluding
the 8,000-character question and fixed instructions; structured output is bounded to 8 KiB.
Exact counts cover all active sessions before paging detail; named title/project/id matches are
prioritized before limits. Each row retains at most three short permission summaries plus its total.

The model proposes follow-ups but never sends them. `observerDelivery.ts` captures the canonical
target, recipient, revision, mode/model and one message UUID for user confirmation, reusing the
Arena's choice resolution and `launchSession` transport with independent draft storage. An absent
history snapshot cannot unfreeze an uncertain UUID: the original POST might still be appending.
Read-only questions remain available during that uncertainty. Observer history retains the latest
100 messages in tab memory; only its draft and frozen delivery enter tab storage. No new canonical
session format or permission owner is introduced.

Observer voice owns a reusable `VoiceInput` context/stream for one explicit foreground start,
with bounded individual clips. Listening enables microphone tracks; transcription, inference and
speech-synthesis playback disable them. Silence ends an utterance, and 15 seconds without initial
speech pauses the loop. Closing, navigation, hiding the page, interruption or microphone loss
releases audio; late answers cannot restart it. The existing one-clip VR capture/review defaults
remain unchanged. Device speech voices may use a service; their locality is shown rather than
assumed. Physical phone voice acceptance remains pending.

Committed store writes, Arena-visible run changes, and attachment changes invalidate shared
snapshots. Fifty-millisecond coalescing and a dirty-during-load flag absorb bursts without losing
the next update. Narrow filesystem watches detect external edits and directory replacements in
canonical session/project, worktree-journal and settings directories; repository trees and build
output are never watched. Repository discovery and provider readiness also refresh on browser
activation or explicit Refresh. Automatic archive and recent-run expiry schedule their own next
deadline while observed; they do not depend on another browser request.

Five-second heartbeats renew liveness and recheck authorization without rebuilding snapshots. A
twenty-second silence aborts a stalled connection; reconnect backs off from one to thirty seconds
and recovers snapshots. Cached browser cards stay stale until the new connection delivers its first
snapshot, even if heartbeats arrive sooner. Peers validate frame size, schema, machine identity,
expiry and revocation, keeping Offline cards and removing their live actions after failure. Machine
bearers cannot subscribe to the personal Arena. Each response retains only the latest pending
snapshot and serializes on demand: peer frames are bounded to 8,001,024 bytes, browser frames to
72,001,024 bytes, independently of stream lifetime. Request abort and the final subscriber's
departure release watches, timers, run notifications and upstream connections.

`browserStreamBudget.ts` prevents workspace responses from consuming an HTTP/1 browser's last
previously available command connection. It counts actual agent response lifetimes, including
the browser-facing remote proxy, and admits at most five combined run/workspace responses per
cohort while a workspace is connected. A new run closes excess workspace responses gracefully;
workspace admission returns 429 until capacity is available. Cached overview state becomes stale
and existing backoff recovers it. Agent execution/admission and command authority are unchanged.
Paired cohorts use the authenticated personal-cookie digest, scoped by host and data directory;
Local mode conservatively groups identical User-Agent values, so separate same-UA profiles may
share a budget. No cookie or UA grants authority. Authorized machine transport without a personal
cookie is exempt. This prevents the new workspace stream from lowering the existing HTTP/1
connection ceiling; it does not resolve the pre-existing limit of six simultaneous run responses.

Workspace snapshots, inactivity sweeps, and recent-checkout listing reuse compact session summaries
in the process-wide `SessionStore`. Every listing checks the combined active/archive file bound
and file metadata; unchanged files avoid transcript reads and schema validation. Changed files
are read through the ordinary validator, concurrent reads of the same version are shared, and
removed entries are pruned. The cache retains only the bounded excerpt, without full transcripts or provider continuation handles;
repository bindings are kept only for server-local recent-checkout ordering and omitted from
executor responses. Full-session routes and revision-checked mutations still read canonical files.

The selected checkout preference and loose-session workspace scopes are machine-qualified under
the `code-ai:device:v1:*` records; focus, next recipient, mode, panels, flat viewport, Spatial
surface/camera/placements, and drafts remain React state. Spatial coordinates are finite, clamped,
count-bounded, and reconciled against live canvas ids. Canonical project and session records do not
gain layout or a home-machine routing field. An immersive session, head/controller poses, temporary
diagram scale, and transcript scroll position are still more ephemeral: they are never written to
`localStorage`, restored after reload, or added to a wire record. Legacy
`code-ai:web2:v1:*` conversation keys are untouched and unread.

In paired mode, `DeviceAccessGate` checks the bounded `/api/auth/status` bootstrap route before it
mounts `AppShell`, preventing catalog and Arena subscriptions from starting on an unpaired browser. The
credential itself is a host-only HttpOnly cookie and therefore is neither browser device state nor
available to client JavaScript. An authenticated header menu lists public device summaries and can
revoke a device or sign out the current one.

Export (`codeai-<session>.json`) includes the roster and per-entry author/provider/role metadata
plus diagram and mark state — never provider session ids, credentials, or server paths.

## Personal-device trust boundary

`local` remains the default access mode. `paired` requires an exact HTTPS public origin and the
dedicated `start:remote` custom server, which terminates TLS, rejects another Host, and stamps every
request with a process-random internal transport marker. Thus accidentally running ordinary
`next start` with paired configuration fails closed instead of treating HTTP as remote transport.
Mutation routes additionally require the browser `Origin` to equal the configured public origin.

`src/server/devices/deviceAuthStore.ts` owns `CODEAI_DATA_DIR/device-auth-v1.json`, independently of
canonical project/session records. `device:pair` writes one salted digest for eight uniformly random
letters (24 choices per letter, about 36.7 bits), displayed as `ABCD-EFGH`. The challenge expires
after ten minutes or five failed guesses and works once; outstanding legacy sixteen-character
codes remain valid until expiry. A successful exchange consumes it and creates a one-year opaque
device credential; the record stores only the device id/label, timestamps, salt, and digest. The
file is atomically replaced as `0600`, the data directory is `0700`, failed guesses are bounded,
and malformed state fails closed. The one personal owner has one authorization scope.

Every private route handler calls the same durable authorization check before parsing request data
or touching repositories, sessions, providers, or the run registry. This includes read snapshots,
NDJSON reattachment, new turns, cancellations, and permission decisions. Only bounded auth status
and pairing-code exchange are unauthenticated; neither returns challenges, cookies, or digests.

## Execution-machine trust boundary

An executor uses the same explicit `paired` HTTPS listener, but machine authorization is separate
from browser-device authorization. `machine:pair` creates a ten-minute, single-use challenge in
`machine-auth-v1.json`. The pairing route accepts a bounded identity exchange only through the
listener's internal TLS marker and returns a one-year opaque credential once; the executor stores
only its salt and digest. Attached-machine credentials can authenticate the shared allowlist of
executor domain routes without a browser `Origin`, but only through that verified transport;
browser auth, the Arena aggregator, and another gateway stay personal-device-only.

The home stores at most eight exact HTTPS origins and outbound credentials in
`machine-registry-v1.json`. It fetches only `/api/machine/snapshot`; that projection cannot expose
the executor's own attachments. Browser operations use `/api/machines/<id>/…`, whose gateway admits
an explicit project/session/repository/run/stream/permission matrix, strips cookies, origins and
authority-bearing response headers, rejects redirects, bounds buffered bodies, and streams NDJSON
without buffering. The credential and origin stay server-side. Remote domain routes then resolve
their own checkout, provider policy, capability set and scheduler exactly as a direct local call
would.

Both records are atomically replaced as `0600` beneath a `0700` data directory and malformed state
fails closed. A clean home-side detach revokes the executor digest; executor-local `machine:peers`
and `machine:revoke` cover a home that removed an attachment while the executor was unreachable.

## Host-owned session store

`src/server/storage/sessionStore.ts` owns `CODEAI_DATA_DIR/session-store-v2` (the data-dir
default remains `~/.code-ai/web2`):

```text
session-store-v2/
  manifest.json       # version + durable host id/label
  writer.lock         # owner token, pid, hostname, heartbeat
  projects/<uuid>.json # one durable project per file
  project-logos/<uuid>.json # optional repository-image choice + exact repository binding
  sessions/<uuid>.json # one complete private session per file
  archived-sessions/<uuid>.json # one recoverable archived session per file
```

The store opens lazily. A live lock excludes a second process; stale takeover uses an owner token
so the old process cannot remove its successor's lock. The process-wide instance and mutation
queue are pinned on `globalThis`, because Next route handlers are compiled into separate bundles.
Every session write flushes a same-directory temporary file before atomic rename. Archive and
restore first persist their lifecycle marker, then atomically rename the record between sibling
directories; startup finishes a transition interrupted between those steps. Store directories are
`0700`; manifest, lock, and session files are `0600`.

Story 132 adds each agent participant's latest provider-reported context occupancy. Codex reads
the active root turn's latest token usage; Claude reads root request input/cache tokens and its
reported model capacity. One attempt-end metadata write upgrades only reporting sessions to
format 14. Live delivery and reconnect replay keep one replaceable context snapshot per run,
independently of ordered activity and required events. The selected agent's composer indicator
uses these reports and shows unknown capacity explicitly; cumulative billing totals are excluded.
Compact Arena summaries carry each participant's saved reading through the machine schema and
workspace subscriptions. Composer and Arena share a 14px circle, with percentage and token counts
in tooltips and accessible labels.

Each project and session has a monotonic revision. A project contains its repository bindings; a
session contains an optional project id, its independent repository bindings, participants,
messages, canvases, annotations, pins, private provider sessions, and cursors. Public snapshots
strip session ids, host-bound session state, cursors, and idempotency keys. Missing/corrupt store
identity fails closed; the whole `session-store-v2` directory is the backup/restore unit. A valid
`session-store-v1` is copied forward once and then ignored; it is never modified (a direct
`conversation-store-v1` upgrade also remains supported). Older
`threads.json` and browser records are not imported or modified.

Project logos are optional decoration stored separately from the strict version-1 project record,
so the previous release can still open projects after a managed rollback. Logo-only changes compare
the project revision and previous logo value under the store queue, atomically replace one sidecar,
and notify workspace subscriptions without changing the base revision. Invalid or stale decoration
is ignored. The image route resolves a current local project binding through the checkout registry,
uses the file viewer's Linux path proof and checkout read ownership, and reads at most 2 MiB.
SVGs are served as isolated image documents; attached-machine responses preserve that policy.
The logo control opens a bounded folder picker using the existing file-list route. The image route
also accepts a validated candidate repository binding and relative path for unsaved previews.

Session records accept version 3 (implicit local execution), version 4 (required `execution:
'local' | 'docker'`), version 5 (version 4 whose user messages may carry report evidence), version 6
(version 5 whose messages may be Auto), version 7 (version 6 that may hold the session's own
`instructions: 'global' | 'isolated'`), and version 8 (version 7 whose user messages may carry
`imageAttachments`). Reads
do not migrate any format; mutations, public snapshots, and exports preserve the version and
execution metadata. New sessions are version 4, except one created with its own global-instructions
choice, which starts at version 7; the mutation that first appends a report upgrades
only that session to version 5, the first Auto message to version 6, and the first message with an
image to version 8 (a version 3 one also gains
its implicit `execution: 'local'`), and no upgrade lowers a version. A build without the feature a
version stands for hides just that session. Docker sessions keep
their fixed single-primary-repository binding.

## CodeAI reports

A headset report (`POST /api/immersive/report`) lands in the home machine's diagnostics directory,
`<dataDir>/diagnostics/<id>.json` plus an optional `<id>.jpg`, pruned to the newest 50. Its id is
the stored base name; every route checks it against one pattern before building a path. The report
may carry the machine/project/session selected when it was captured, but only as a label.

What decides whether reports are visible and attachable is the **self project**:
`src/server/repository/selfProject.ts` accepts a project only when its primary repository binding
belongs to this host and resolves, through `CheckoutRegistry`, to the same real path as
`config.installationRoot` (the working directory, or `CODEAI_INSTALLATION_ROOT` for the end-to-end
server). `GET /api/immersive/reports`, `/reports/<id>`, and `/reports/<id>/image` take a project id,
re-check that rule on every request, are personal-device-only, return no host paths, and answer
`private, no-store`. Remote executors never serve reports, and a turn requested by an attached home
machine's bearer credential may not name any.

A message names report ids, never paths or bytes. The message route re-checks the session's
project, resolves each id from the session's promoted copy first and the diagnostics directory
second, and refuses an unavailable report, a fifth report, or a session holding more than 64 MB of
evidence before it reserves a run. After reservation it copies diagnostics evidence to
`<dataDir>/attachments/<session>/reports/` (`0700` directories, `0600` files; JPEG then JSON, each
renamed into place, then the directory flushed) and only then appends the message, whose record
keeps bounded metadata. A crash between the two leaves an unreferenced copy that the next send
reuses. Promoted copies are never
pruned; they follow the session through restart and archive/restore. Turn preparation copies them
into the run directory; the prompt names them as untrusted observed evidence, Codex receives each
JPEG as `localImage`, and Claude reads the same files from its added directory.

## Message images

An image pasted into the composer or dropped on it is the turn's, not the session's. The browser
(`src/features/conversation/imageAttachments.ts`) decodes it and draws it again on a canvas, so the
request carries a fresh PNG or JPEG data URL of at most 2048 px and `MAX_IMAGE_BYTES`; the prepared
images wait in browser memory per session, never in `localStorage`. The shell refuses a file dragged
anywhere but the composer, with the conversation open or closed, so a missed drop never navigates
away. A pending image can open in the desktop drawing canvas; its selection and pixel-coordinate
marks also stay in browser memory per session. `imageCanvas.ts` embeds its prepared pixels into
the existing SVG/ink exporter, then bounds the marked copy through `prepareImage` again. The
original image and ink remain editable after failed preparation, rejection, or cancellation.
Image camera changes and marks never update durable canvas records or device storage, and its
export frame never replaces an attached diagram or sketch's frame. The message route decodes each
one before it reserves a run and refuses a fifth image, another type, a PNG or JPEG without its
format's signature and end marker (a mislabelled or cut-short image; the inside is the provider's to
decode), and anything over the byte bound (`decodeImageAttachments` in
`src/server/storage/tempAttachments.ts`). The user message keeps `{ mediaType, bytes }` per image
and nothing else. Turn preparation writes `image-N.png|jpg` and `image-attachments.json` into the
run directory, which is removed with the turn; the prompt names them, Codex receives each as
`localImage` (local and Docker), and Claude reads the files from its added directory. There is no
stored copy and no route that serves one.

## The streamed agent route

`POST /api/agent/message` is the one turn-executing endpoint.

1. Validate the request against `src/shared/protocol.ts`, load the canonical session, and
   resolve its participant, primary repository binding, host-bound session, and mode. The request
   contains neither a checkout id nor transcript.
2. Refuse unavailable/foreign/stale repository bindings and foreign-host sessions before provider
   spawn. Reserve the session, provider session, checkout access, and bounded queue position in
   `src/server/runs/runRegistry.ts`. The conversation composer can opt into same-session queuing
   with `queueIfBusy`. This POST returns durable acceptance while the active stream stays attached.
   The scheduler promotes one turn per session in saved order, and each follow-up uses one of
   the machine's 32 waiting places. Conflicts are 409 and queue overflow is 429 before persistence.
3. Append the user message idempotently, then activate its reservation. The machine executes up to
   `CODEAI_MAX_CONCURRENT_RUNS` eligible turns (default 2): Ask/Plan are checkout readers, Agent is
   an exclusive writer, and a waiting writer blocks later readers on that checkout without blocking
   eligible work elsewhere.
   New-session **Queue session** sends `waitForCheckout: true` for its first turn. The scheduler
   waits for earlier saved conversations on overlapping primary checkouts to be archived, including
   idle conversations. Snapshot-based admission is serialized with archive/restore; earlier live
   reservations also count, and failed appends release their provisional dependencies. Completing a
   turn does not advance this idea queue. Ordinary follow-ups, Push, Undo and worktree creation can
   proceed while ideas wait. A successful manual or inactivity archive releases successors; they
   then take exclusive checkout access even in Ask/Plan, retaining it through mode changes. Provider
   permissions still follow the mode. **Run now** saves the selected session's switch to ordinary
   scheduling before dispatch, so it can share read access and can start while earlier sessions
   remain active. Checkout locks and machine capacity still govern dispatch. The bounded scheduler
   owns cancellation and browser reconnection. Accepted waiting requests are journaled on disk and
   restored after process restart, with execution claimed before provider/checkpoint effects.
   Acceptance headers report the run id and current state. `POST /api/agent/queued-message` compares and saves queued message text
   under a promotion guard, retaining evidence, mode and identity; cancellation waits for this save.
   A text-only follow-up for the same Codex participant and mode can **Steer** the active turn.
   `POST /api/agent/steer` compares the saved text and targets the exact CodeAI run and Codex turn.
   It claims the queued request in the restart journal before sending `turn/steer`. A provider
   rejection keeps the message queued. Uncertain delivery stops promotion to prevent a second send.
4. When the scheduler starts the turn, build the historical prompt delta from the current canonical
   record and a bounded per-run directory under `<dataDir>/run-attachments/` (`code-ai-run-*`), outside
   the repository and outside the system temp directory an Auto sandbox leaves writable, holding
   diagram attachments, the message's promoted CodeAI reports (JSON, optional JPEG, and
   `report-attachments.json`), the request's images (`image-N.png|jpg` and
   `image-attachments.json`), plus git status/diff snapshots from `src/server/repository/`.
5. Compose the prompt in `src/server/conversation/prompt.ts`: mode contract, participant identity
   and role contract, the historical-context JSON delta, and the current request as one JSON
   value. Historical text is data, never framing.
6. Spawn the provider adapter (`claude` directly, `codex` as an `app-server` stdio child) and
   stream NDJSON events back to the browser: tool activity, text deltas, permission requests,
   and the result.
7. Parse the answer in `src/server/conversation/responseParser.ts` — Markdown plus zero or more
   fenced Mermaid blocks, validated by `src/features/diagram/mermaid/mermaidPolicy.ts`, plus
   evidence comments.
8. Commit the assistant message, user delivery state, and participant cursor in one revision before
   emitting the durable assistant event. Remove the run directory, always.

After the first successful reply, `conversationTitle.ts` makes one best-effort background title
request through the same provider/execution login, using bounded opening-prompt/reply excerpts.
It uses a fresh provider session, private scratch directory and restricted title invocation; Docker
mounts no checkout and uses separate `title-lease`/`title-worker` resources, which orphan cleanup
removes without attributing interrupted conversation delivery. At most two title jobs run per process,
with no queue or retries. The 30-second deadline and 1 KiB result bound are independent of foreground
run ownership; provider/Docker teardown can outlast the deadline. Failure retains the placeholder.
The conditional serialized title mutation preserves messages, provider cursors and `updatedAt`.
Arena summaries reconcile title and agent-archive permission/check metadata; the next revisioned
edit fetches a complete snapshot first if the observed metadata revision is newer. The disposable
title watermark is never exported.

Story 138's `agentSessionArchive.ts` uses the same restricted background invocation with purpose
`archive-check`, returning only ARCHIVE/KEEP_OPEN. Format 15 persists explicit per-session permission
and check identity/status; new sessions and continuations default off. It waits for scheduler
completion after a successful saved reply, then runs without a checkout/session execution slot.
The checker receives complete saved conversation text up to 64 KiB (larger contexts remain open),
has a 30-second timeout and 1 KiB output bound, and admits two inferences per process. One pending
latest reply per session coalesces follow-ups. Failure/overflow leave the session open; a later
successful reply triggers a new automatic check. There is no manual completion-check action.
Archive obtains the existing session lease and checks permission, final-message/check identity and
revision inside the store writer boundary before notifying queued successors. New messages,
permission changes, manual archive and Restore invalidate pending decisions. Summaries carry
attribution/status; loaded views reject pre-archive snapshots and offer Restore. The working prompt,
provider conversation, transcript and activity have no completion-check instructions or replies.

A request beginning with `/model` on its own line also opts into a bounded `codeai-model` JSON
emission. `src/shared/softwareModel.ts` owns the vocabulary and source-based ids;
`src/server/model/agentEmission.ts` validates the entire suggestion and assigns LLM provenance.
After successful answer storage, `repositoryModelStore.ts` synchronously merges by id into
process-local state keyed by the resolved executing checkout path. Sixteen repositories each hold
at most 2,000 entities, 4,000 relations and 2 MiB; the least recently updated repository is evicted
when a seventeenth arrives. Whole-emission limits are 256 entities, 512 relations and 128 KiB.
No model data enters a new session schema; the original JSON and suggestion/rejection label stay
in existing code blocks. Missing/rejected output does not fail a turn. Story 7 will add durable
storage/invalidation; Story 9 will expose model queries as Mermaid lenses.

`GET /api/agent/runs` discovers queued, running, needs-you, and recently finished descriptors.
`GET /api/agent/stream` reattaches a detached browser by run id; `POST /api/agent/cancel` ends
queued or executing work. `POST /api/agent/run-now` releases the selected turn's archive wait.
`POST /api/agent/permission` resolves a pending approval card.

**A run outlives the page that started it.** Closing the tab or reloading only detaches the
browser. Reopening the session replays activity, any pending approval, and the answer. A
finished run stays reattachable for five minutes.

Live delivery in `src/app/api/agent/eventStream.ts` follows consumer demand. Each attachment keeps
at most one pending live history snapshot, bounded by the 1 MiB turn contract and serialized only
when read, plus at most 8 MiB of encoded required events. A newer snapshot supersedes pending
history and moves after intervening required events. The advertised replay prefix remains intact;
approvals, decisions, final answers, and terminal events retain order. Producer completion detaches
the subscription but drains accepted output before EOF. Required-event overflow or reader
cancellation ends only that attachment; execution, permissions, checkout ownership, and registry
replay remain available. Snapshot bursts alone do not force disconnection.

## Permissions

In Agent mode every side effect raises a permission card. `src/server/runs/permissionBroker.ts`
correlates the provider's approval request to the active run/session/turn, sanitizes it, and waits
for one allow/deny decision. While a card is pending the run's timeout clock is paused. An
unanswered card waits indefinitely by default: unset or `0` `CODEAI_APPROVAL_TIMEOUT_MS`
disables expiry, while `5000`–`3600000` milliseconds enables auto-denial. The legacy
`CODEAI_WEB2_APPROVAL_TIMEOUT_MS` alias remains valid, with the neutral name taking precedence.
A denial is reported to the model as a decision — the run continues. Cancelling resolves pending
cards as denied before terminating the child. Provider completion also clears pending requests.

Native and Guarded Local Codex writing turns reuse this broker for provider-managed subagent
command/file approvals. Guarded enables built-in delegation without widening its per-turn policy. `codexSubagentThreads.ts` verifies a bounded ancestor chain from provider thread metadata
(`parentThreadId`, or the older source parent field), and tracks each child's live turn separately.
Child notifications and callbacks already arrive on the root App Server connection; a missing
metadata notification triggers one `thread/read` per discovered thread, with a three-second
lookup timeout. Discovery is limited to 64 threads, 16 ancestry levels and 128 completed turns
per child; callbacks are limited to 32 pending and 1,024 identities per provider turn. Shared
provider session IDs alone never grant approval eligibility.

Cards identify their child in the detail and retain the root CodeAI run/session. File previews are
keyed by thread, turn and item. Child text, usage, errors and completion cannot become the parent's
answer or finish its run. Individual callback/turn/thread resolution and ancestry invalidation
cancel only affected cards; root teardown cancels all. Previously verified live descendants remain
interrupt and terminal-cleanup targets even if their ancestry later becomes invalid or they
complete. Early root callbacks wait for the actual turn ID; a stale root cannot be allowed later.
The browser request body, session format, Docker escalation refusal and both disabled turn-wide
permission features retain their contracts. One tracker owns discovery, approval eligibility and
cleanup ownership, with spawn activity used only as a discovery hint.

SDK cleanup waits for the started turn identity, acknowledges active-turn interruptions and stops
background terminals before EOF. Linux additionally monitors the provider process tree before
sending user input and force-stops captured survivors before releasing admission. Host fallback
uses SIGKILL for workers and the launcher after SDK/EOF stopping, avoiding another TERM-handler
window that could create replacements. Outside Linux, failed
SDK stopping, missing metadata or discovery overflow holds admission and reports “Stopping Codex”;
a coordinator exit alone is no proof that workers stopped. A permanently unconfirmed cleanup may
keep admission locked for the process lifetime. Physical non-Linux behavior is not yet verified.

Waiting turns keep their concurrency slot and checkout access; a writing turn still blocks other
turns on its checkout, Undo, and managed Build & restart. Browser detachment preserves the live
request, but approvals are machine-memory state and cannot resume after a server restart or
provider exit. Checkpoint retention remains seven days from capture, even if a turn waits that long.

Ask and Plan never prompt: they run under a server-owned read-only profile plus a fixed git/gh
read allowlist. A command matching no rule is auto-denied and shown as a denial in the timeline.

## Repository access

`RepositoryFilesProvider` owns disposable source/diff tabs for the focused conversation and
executing machine. `RepositoryFilePane` renders them independently of repository navigation;
the shell owns pane visibility, width and maximize. Scope changes clear tabs and abort reads.
Source reads retain the existing bounded, authorized file routes; diff tabs use the same Git
diff route and refresh revision as repository review. Contents and tabs are not durable records.
The visible source or Markdown tab checks every three seconds and on browser activation. Managed
worktrees check every 15 seconds because each read verifies their Git linkage. Unchanged reads
return no file body. Rechecks may reuse up to 30 seconds of checkout discovery, with the selected
checkout and file path verified on each read.

`src/server/repository/gitRepository.ts` runs a fixed set of read-only git invocations without a
shell, in the selected repository checkout, with bounded output
(`CODEAI_MAX_GIT_CONTEXT_BYTES`). It backs the repository sidebar (status, changed files, diffs)
and the per-run context snapshots. Agent mode's writes go through the provider's own tools under
approval, not through this module.

`src/server/repository/gitPush.ts` is a guarded mutation: a user's click in Changes
sends the current branch to its own name on the selected remote, on the host, with the user's
credentials. Its contract is in the [Story 121](../stories/STORY-20261101-push-from-changes.md)
invariants: the local configuration
passes an allowlist through the ordinary read path, with contained metadata and leases that keep
source and managed sibling writers out until Git exits; transports are limited to HTTPS and SSH;
and hooks never run. Advisory global/system configuration reads disable repository discovery so
host Git does not open local configuration while status permits writers.

`src/server/repository/gitBranches.ts` lists existing local branches on demand and switches one on
an explicit same-origin browser request. The click checks the expected branch/commit under exclusive
checkout access, excludes related writers, and reuses the local-configuration allowlist in
`gitLocalConfiguration.ts`. Managed siblings retain their verified linkage; discovered ordinary
checkouts must prove independent metadata or exclude writers too. Unverified linked worktrees
require a terminal. Inspection stays in the isolated helper after Docker provisioning. The offline
host switch disables hooks, filters, credentials, network and submodule recursion; it never forces,
stashes, or overwrites ignored files. The existing repository revision refreshes review/history/files.
See [Story 137](../stories/STORY-20261111-switch-repository-branches.md).

[Story 142](../stories/STORY-20261116-git-stage-commit-details.md) adds explicit Stage/Unstage and
Commit staged controls. `gitIndex.ts` derives the displayed status and staged comparison token from
one porcelain-v2 read, including HEAD, branch, staged paths/modes/blobs while excluding working edits.
Output scales with changed paths. `gitChanges.ts` checks that token under `gitMutation.ts`'s shared
checkout-family ownership and host-configuration proof (also used by branch switching). Stage,
Unstage and Commit tolerate unlocked registrations for missing worktrees after excluding writers at
their recorded paths. Mutations are exact-origin, device-authorized and local-only. They never
implicitly stage or discard working files. Commits use the owner's configured identity with hooks
and signing disabled. Drafts survive failed requests and History navigation. Immutable commit details
and exact-file patches use the bounded credential-free read transport through the attached-machine gateway. Merge
patches compare with the first parent; root patches use the empty tree.

## Diagrams

Mermaid source is the canonical stored artifact. Diagrams are immutable: a revision is a new
artifact, never a patch. `mermaidPolicy.ts` normalizes and validates source on both sides of the
boundary (the browser before storing, the server before accepting); `mermaidRenderer.ts` is
browser-only and produces the SVG. Annotations are vector marks held beside the artifact in
`src/features/diagram/annotations/`, exported as a composite PNG only for attachment.

`CanvasWorkspace` keeps Flat as the default and mounts
`src/features/diagram/spatial/SpatialBoundary.tsx` only after Spatial is selected. That lightweight
client boundary checks WebGL and contains dynamic-import/context failures; the R3F, drei, Three.js,
SVG rasterization, and scene modules stay in a separate client-only chunk. The room projects at
most twelve canonical diagrams/sketches as panels. Each current-theme preview is capped at a
2,048-pixel long edge and two million texels; the active texture plus one common peer downscale is
bounded to sixteen million base-level texels, with mipmaps disabled and labelled placeholders for
smaller results. A module-owned ledger disposes object URLs, textures, materials, and geometry on
replacement or unmount. `frameloop="demand"` keeps the settled room idle. None of these derived
pixels or layouts enters the session export or the stable light attachment renderer.

`AppShell` keeps `src/features/shell/immersive/ImmersiveBoundary.tsx` mounted during catalog loading
and across the persistent shell routes. This lightweight boundary probes secure context, device
authorization, and `immersive-vr` support without importing Three.js. A successful probe lazily
prepares a separate R3F renderer and `ImmersiveBridge`, so the explicit Enter VR gesture can request
a session immediately. Flat/Spatial selection is independent; desktop Spatial resources are
suspended while immersive and restored from their existing device state on exit.

The bridge owns one `@react-three/xr` store with controller rays and `local-floor`/`local` reference
space handling. Normal project/machine/session and Arena/Inbox navigation does not replace it.
AppShell supplies records, loading/error status, and explicitly addressed session-opening commands
from its existing workspace subscription owner, including each session's modification timestamp. The
conversation-list view replaces the chat within its panel, sorts all machines' choices newest first,
and shows relative update times. It initially exposes 20 choices; Load more appends another 20 from
the available catalog without moving the reading position. One fixed 1024×1024 texture draws only
visible rows. Activity labels refresh each minute. `useImmersiveScroll` shares wheel, thumbstick,
and captured-drag handling with the chat; dragging suppresses row selection. Back in the upper-left
header restores the existing chat scroll state. Canvas
rendering stays in the diagram feature and failures remain local; the opaque environment is a
separate presentation component. Conversation combines continuous scrolling with the shared draft,
agent controls, and local voice input.

`ArenaTools` is the fourth world panel and consumes that same workspace subscription owner. Its pure model
reuses the DOM Arena's grouping and Inbox derivation, qualifies every row by machine, and pages six
summaries without mounting another stream or detailed session scene. Active, Inbox, and Archived
actions call AppShell's canonical open/create/archive/restore/read handlers. Offline rows stay
non-actionable. A background permission captures machine/session/run/request identity before focus
changes; Session tools opens that exact request and Return restores the prior device view and draft.

The XR resource ledger enforces a 5,592,405-logical-texel aggregate cap and 2,048-pixel edge cap,
charging mipmapped surfaces at 4/3 of their base pixels. Story 46 reserves at most 1.1 million base
texels for the active canvas, 1,048,576 for the
conversation, 786,432 for evidence, and bounded textures for launcher rows, panel chrome, and the
protected tool/status strip. Story 47 uses 96×96 icon textures and allocates hover labels only
after 450 ms of hover, with a 150 ms fade and muted theme colors. Tooltip materials disable depth
testing/writing and render after controls to prevent occlusion. Inline input adds one 1024×256
texture beneath the transcript. Speech review/editing and Agents replace the transcript texture with smaller draft/status surfaces
and contextual controls; browser tests enforce the aggregate cap including recovery surfaces.
Resize labels and contextual Arena actions are allocated only while rendered; pager glyphs and the
recovery-strip panel names are shared across their simultaneous uses.
Closed panels unmount their content. The conversation stays mounted but hidden during resizing
to preserve its voice operation; other panels release their content for the size menu.
Story 49 gives the active canvas and optional comparison equal shares of an 800,000-texel canvas
allowance so both remain readable without exceeding the workspace aggregate.
Dragging keeps content visible with its actions disabled. Replaced content releases its resources. System end,
authorization/unmount, page departure, and WebGL loss end immersion; a late entry
result after departure or unmount is also ended. Controller removal/reconnection and temporary
hidden/blurred visibility preserve the XR session; the runtime pauses/resumes rendering and input.
No XR pose, scale, scroll position, paging, or resource enters canonical records or desktop layouts.

`immersiveReport.ts` holds the recent error text in memory only and posts it, the retained
diagnostics, and the view context to `POST /api/immersive/report`, which
`src/server/diagnostics/immersiveReports.ts` validates, writes to `<dataDir>/diagnostics/` at mode
`0600`, prunes to the newest 50 reports, and announces on the server terminal. `immersiveCapture.ts`
renders the report's screenshot in the XR frame: a transient render target sized from the captured
view's own projection, `xr.enabled` briefly false so the renderer honors the supplied camera, a pixel
read flipped into a JPEG, and disposal in the same frame, so neither the texture budget nor the resource ledger sees it. A deliberate report
first runs `captureCountdown.ts`: a three-second deadline advanced once per rendered frame on the
clock it was started with, never a timer, so a second press or leaving the workspace ends it, and the
capture frame is taken only once the rasterized status line no longer shows the countdown. Automatic forwarding
is rate-limited per document; the wire schema and its bounds live in `src/shared/immersiveReport.ts`.

`immersiveDiagnostics.ts` retains up to 256 device-local lifecycle events and ten-second samples
at `code-ai:device:v1:immersive-diagnostics`, best-effort across reloads. The remote console can read
`window.__CODEAI_VR_DIAGNOSTICS__()`. Samples include application counters, renderer allocation
counts, visibility/controller count, and optional browser heap usage. A bounded quarter-millisecond
histogram keeps median/p95 frame intervals across the complete session without retaining every frame;
the session end includes exact application-resource peaks and sampled renderer/heap peaks, followed
by a post-unmount baseline sample. Page start times distinguish documents. It records neither
content/poses nor arbitrary error messages; native error details
remain in DevTools. Sampling and error listeners are removed when the session finishes. Storage
failure falls back to memory. This adds no Three.js import to the non-lazy boundary.

`workspaceLayout.ts` validates continuous forward angles, bounded distance/height, and four size
presets. `useImmersiveLayout` stores version 5 disposable device views at the existing
`code-ai:device:v1:immersive-layout` key, keyed by machine/project/session; version 1 slot placements
migrate to angles and the closest size preset. Versions 1–4 migrate untouched defaults into four
non-overlapping Arena/Evidence/Canvas/Conversation positions, preserving explicitly moved positions
and dropping the old separate Sessions panel. Evidence starts closed, retaining explicit visibility choices.
Bottom panel buttons toggle visibility and show open state. `WorkspacePanel` owns an icon strip below the frame
with a captured drag handle, Size menu, Close action, and non-interactive ray-hover tooltips.
Toolbar and icon textures are shared across the three panels; tooltip opacity belongs to each control.
`usePanelDrag` follows the
controller ray and converts the result to workspace coordinates; physical push/pull receives 4×
depth gain over 2.0–4.5 m without amplifying lateral or vertical motion.
Drag previews stay in memory, release commits
once, and cancellation discards the preview. Live content does not change focus or placement.
Re-entry and reset place the workspace origin
at the current eye position and horizontal viewing direction, without storing tracking or moving
the camera. The nearer tool/status strip stays outside every closable panel.

AppShell owns the shared repository status/selection and diff hooks. DOM and immersive Evidence
consume the same read-only result and refresh/select actions; Evidence never fetches independently.
Responses are scoped to API origin, checkout, and file, and abandoned requests are ignored.
The visible desktop Repository refreshes on opening and browser activation, with browser signals
debounced for 150 ms. Completed agent streams refresh the selected checkout only when the source
machine and session binding match, after checkpoint cleanup and checkout release. Status reads
serialize with one pending follow-up; each completed attempt invalidates independent diff/history
reads. Existing review content stays mounted during refresh, and status failures retain the last
snapshot with explicit error feedback and no stale push offer. Git history loads only while visible.
Diff raster pages wrap monospace text to the available line/column budget. The immersive surface can
cycle only among the active session's repository bindings and always displays its machine, checkout,
branch, file status, path, loading/error state, and bounded-read provenance.

`CanvasReviewTools` projects the active canvas and one optional comparison. Texture UV intersections
map directly into the immutable artifact viewBox, independent of panel placement and scale. Its
pen/rectangle/arrow/text/eraser actions feed the shared bounded drawing reducer; labels reuse
`InlineConversationInput`, including the Quest system-keyboard bridge. AppShell remains the owner of
durable annotation saves, sketch creation, attachment selection, and stable light composite export.
Flat observes external VR annotation snapshots, while hydration retains a newer optimistic snapshot
when an older save response arrives. A marked attachment whose composite cannot be produced is not
sent: the shared draft and attachment remain available and the immersive status reports the retry.

`ConversationTools` keeps input below the chat; History and Agents occupy the panel's upper right. Its
typed `ImmersiveConversationControls` contract receives drafts, roster, mode, attachment summaries,
and captured send/cancel actions from AppShell. It owns temporary word selection, bounded undo,
speech review, contextual editing, and draft paging. `ConversationHistory` lays out the full loaded
transcript as user/agent bubbles using shared proportional wrapping. It repaints only visible entries
and lines into one fixed 1024×1024 texture, so history length does not increase GPU allocation.
Thumbstick, wheel, and captured trigger-drag input update a continuous scroll offset.
AppShell keeps a synchronous per-session send guard through
attachment preparation and clears an unchanged draft only after a successful final response.
Cancellation captures session/run identity; roster commands keep the existing DOM capabilities.
Streaming preserves older scroll offsets and follows the bottom only when already there. Latest
and Send return to current activity. Latest floats inside the scroll viewport only away from bottom.
Cancel remains available in the chat view, replacing Send during a run.

`InlineConversationInput` owns a bounded raster field, measured wrapping, and ray-to-caret mapping.
When the active `XRSession` reports `isSystemKeyboardSupported`, selecting the field focuses a
one-pixel DOM textarea and opens Quest's system keyboard. `nativeKeyboardEditing` retains the
canonical draft and clicked selection separately; native value changes replace only that selected
range. Native correction, prediction, and dictation can therefore revise their own insertion buffer
without exposing the surrounding draft to Quest's first-input replacement.

The native buffer begins with an invisible word-joiner guard. Removing the guard is interpreted as
Backspace against the retained draft, using grapheme boundaries, then the guard is restored for
another deletion. Explicit empty composition/insertion events do not delete text. Erasing a native
replacement commits its empty range before another Backspace, and literal input such as “Delete” is
always text. The bridge enforces the shared draft cap and strips the guard from canonical state.
This is an experimental browser workaround: automated tests can validate value translation but
cannot prove that Quest's private IME accepts programmatic guard restoration. Physical acceptance
must cover first/repeated Backspace, speech, prediction, composition, dismissal, and reopening.

Browsers without the WebXR system keyboard keep the full textarea and ordinary selection behavior.
Enter adds a newline, Escape blurs, and only Send submits. Disable, navigation, and unmount blur and
remove the textarea while retaining the shell draft. No additional keyboard texture is allocated.
The browser's `visible-blurred` lifecycle continues to preserve the XR session.

`useVoiceDraft` scopes an abort controller to one mounted session's chat input. Header navigation
is disabled during capture, transcription, and unapplied speech review. `voiceCapture`
loads `/voice-capture.js` only after deliberate dictation, uses a silent AudioWorklet output and
bounded 16 kHz PCM chunks, reports measured RMS levels and captured duration to the UI, and closes
tracks/context/ports on stop or abandonment. Interaction locking during panel movement does not
change voice ownership. The worklet and
main-thread timer independently enforce 60 seconds. Dictation does not depend on a keyboard or browser speech service.
`/api/voice` is a home-only, paired personal-device route; it is not an executor gateway capability.
It checks the exact mono PCM16 WAV contract, limits streamed uploads and their duration, admits
one request, and calls the configured HTTP loopback Whisper origin with redirects disabled.
Audio remains in memory. Browser abort and the 90-second deadline close the Whisper request;
the documented engine version cancels on disconnect. Authorization is checked again before
returning text. No audio or transcript is added to XR diagnostics. See the
[voice setup](user-guide.md#local-voice-input-in-vr) for the tested engine revision and pending
physical Quest validation.

The response policy `xr-spatial-tracking=(self)` grants only the same origin. On a personal device,
the shell passes immersive authorization only after the existing pairing and secure-transport gate,
so XR adds no route, credential, or access around the home server. The paired trusted-HTTPS
`start:remote` origin is the supported headset transport; an allowed development hostname over HTTP
does not qualify.

### Remaining immersive workspace work

Story 45 establishes shell ownership and navigation; Story 46 implements bounded movable panels;
Story 47 implements conversation commands and local voice capture/transcription/correction.
Story 48 adds `SessionTools` within the conversation panel: a local-execution session launcher,
existing-checkout attachment, and paged permission inspection. `usePermissionDecisions` is the
shared DOM/XR command owner, keyed by captured machine/session/run/request identity, with bounded
device-only outcomes and explicit refresh before retrying an uncertain delivery. The existing
workspace subscription and run stream supply requests; existing authorized routes decide them. Session creation,
repository attachment, draft retry, cancellation, and device revocation reuse shell actions and
the pairing gate. Neither speech nor card focus can approve a permission.
Story 49 adds session-checkout evidence, artifact comparison, controller-authored canonical marks,
sketch creation, and marked composite attachments through the existing shared owners. Story 50
turns supported Mermaid flowcharts into spatial geometry. Story 51 shipped after the user accepted
the combined Quest 3S journey on September 20, 2026.
The [immersive workspace epic](../stories/EPIC-20260905-immersive-workspace.md) owns the remaining
working surfaces and headset acceptance.

The accepted first release covers one complete session on Quest 3S: movable tools,
controller/voice input, permission decisions, repository diffs and marks, and derived spatial
Mermaid flowcharts.
Device panel layout remains separate from desktop camera state and
canonical records. Story 52 now adds the multi-session VR Arena on top of that accepted work loop;
its automated implementation is complete and its own physical multi-session run remains pending.
Model-native geometry, lenses, and provenance remain owned by the software-model track.

AR/passthrough is a retained future option in the epic. Keep the virtual environment/background
separate from reusable panels, diagram content, and session commands so that this option remains
open. No AR runtime, room mapping, or anchor persistence is required by the current VR milestones;
those need their own feasibility and interaction scope.

## Current constraints

These are real and deliberate, and they bound what can be built next:

- one queued or executing turn per session and per concrete provider session;
- a bounded queue backed by durable waiting requests and 1–8 execution slots on each machine;
  waiting turns survive process restart, and planned managed restarts also save cleanly suspended
  running turns. Uncertain executions and deliveries are not automatically replayed;
- one Arena across the home and up to eight direct attached executors, while the focused shell uses
  one machine catalog and several machine-qualified device-local tabbed views;
- a session may be loose and may bind zero or several repositories; the repository sidebar follows
  a device-selected binding while turns continue to use the primary binding;
- paired personal devices see committed host content after entry or activation and can reconnect to
  live turns, but idle views have no continuous transcript synchronization or presence;
- Offline executors retain only cached Arena cards, not transcripts/canvases or actionable run
  state; sessions and projects are neither moved nor replicated between machines;
- attachment is direct: there is no discovery, relay, NAT traversal, transitive federation, or
  coordinator-owned continuity;
- writing modes edit the real working tree, with private, bounded before-turn file checkpoints on
  the executing machine. `turnCheckpoints.ts` finalizes recovery before releasing checkout access;
  authenticated status/Undo routes share the scheduler's exclusive checkout lease. Desktop and VR
  use one recovery owner. Git/private/ignored files and external effects remain outside Undo;
- a capability restriction, not an OS or container boundary — the CLI runs as the desktop user.

The direction past this direct home/executor topology — durable continuity and spatial surfaces —
is in [vision.md](vision.md), with record-level engineering notes in
[multi-project-session-environment.md](multi-project-session-environment.md) and the names in
[vocabulary.md](vocabulary.md).

## Configuration

`src/server/config.ts` resolves every setting as
`CODEAI_<NAME> ?? CODEAI_WEB2_<NAME> ?? default`, treating an empty assignment as unset on either
name. Validation runs on whichever raw value is selected, so an invalid neutral value fails rather
than falling back. See [.env.example](../.env.example) and
[the user guide](user-guide.md#configuration).
