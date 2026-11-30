# Architecture change atlas

Open **Repository → Atlas** in the desktop workspace. Enter two local refs or commit IDs.
The initial comparison is HEAD's first parent to HEAD. CodeAI resolves both inputs once and
shows the resulting commit IDs. This works on a clean branch and leaves the working tree,
index, History, and staging workflow alone.

The atlas has three layers.

- **System architecture.** The [CodeAI manifest](../src/server/repository/codeAiArchitecture.json)
  is a reviewed map of component responsibilities and typed relations. It accompanies checkouts
  descended from the bundled CodeAI lineage anchor. Other repositories can still review every Git
  path. The graph includes unchanged landmarks. Component and relation counts are mapped hunks,
  and a hunk can count in several places.
- **Change overlay.** All paths lists the exact committed comparison, including renames, binary
  changes, mode changes, and changes without a semantic assignment. Mapped here and Unassigned
  & metadata can expand independently. Assignments require a changed line to intersect a reviewed
  span at its exact path and blob ID. Context lines and suggestive filenames or strings alone
  do not assign changes. The overlay counts each hunk once in its total.
- **Personal viewport.** Pin a hunk or source proof to read it below the map. Three equal-width
  columns fit on a wide desktop. Arrows reveal additional pins, with an explicit count outside
  the view. Closing a panel removes it from the shelf. The browser saves the immutable pair,
  expansions, selected landmark, pins, and scroll positions by executor and checkout.

## Evidence

The strict [manifest schema](../src/shared/architectureAtlas.ts) accepts component IDs, names
and roles, typed relations, and bounded path/blob/line references. Each HTTP relation carries
its method and route. Add another reviewed proof variant when the source or target changes.
A blob can support multiple commits that contain the same bytes at the same path. It is never
used to resolve a span from a different blob. Review a proposal against both sides of the link
before adding it to the manifest.

A verified local HTTP link has both source and handler proofs in the same commit, plus the
routing helper when relevant. The label identifies whether the proofs came from base or head.
For `machineApiPath` and `machineApiBase`, routing to an attached machine is conditional.
The proof covers the reviewed source and the local branch of routing. Edges without matching
proofs show their unverified status. The atlas reads Git objects for
source evidence and unified patches. It never executes the mapped code or derives semantics
from an LLM.

## Bounds

A comparison holds up to 512 changed paths. If Git's 4 MiB patch read or the 12,000-hunk
index is exceeded, the atlas preserves the complete bounded path inventory and offers
individual file patches. An individual diff read is capped at 4 MiB and a displayed excerpt
at 256 KiB. Source proof reads are limited to 1 MiB and 200 lines per span. The shelf holds
up to 24 pins. Errors are visible and a comparison exceeding the path limit asks for a
smaller range.

## Verify

Use a clone with the historical commits available. Compare base
`d634799960fac17d1d28413a722c130562711490` to head
`2ba5e978840bf15d9d204f872b4bdb0acaf15833`. This gives 24 paths and 55 hunks.
Select the **POST /api/agent/run-now** relation, then **Run now → registry** and
**Run scheduler**. The Git excerpts show the AppShell request at line 2653,
the route dispatch at line 21, the registry method at lines 780–807, and the
scheduler's `{ ok: true, queued: true }` assertion at line 103.

`npm test -- test/gitAtlas.test.ts` exercises real Git and proof drift. Run the
Chrome journey via `npm run test:e2e -- e2e/architecture-atlas.spec.ts`. Set
`CODEAI_ATLAS_DEMO_BASE` to the topic's base commit to also capture its full
committed delta against HEAD in the Playwright output directory.
