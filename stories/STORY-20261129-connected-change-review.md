# Story — Connected change review in the workspace

**Status:** Shipped · **Type:** Full-stack

## Motivation

Reviewers should see a changed file’s direct code neighbors and reach its precise Git patch from the workspace. This follows the file-level scope in [Change-Focused Review View](STORY-20260501-change-focused-review-view.md) and the credibility principle in [The software model](../docs/software-model.md#principles).

## Where the code is

- [RepositoryPanel.tsx:27](../src/features/repository/RepositoryPanel.tsx#L27) routes graph and list selections to the same file tabs.
- [RepositoryChangeGraph.tsx:91](../src/features/repository/RepositoryChangeGraph.tsx#L91) displays changed files and the focused node’s incoming and outgoing edges.
- [change-graph/route.ts:10](../src/app/api/repository/change-graph/route.ts#L10) authorizes the device and resolves its checkout.
- [gitChangeGraph.ts:62](../src/server/repository/gitChangeGraph.ts#L62) seeds from Git status and scans verified working-tree sources.
- [gitRepository.ts:140](../src/server/repository/gitRepository.ts#L140) reads exact staged and unstaged patches, passing both literal paths for a rename.

## Behavior and limits

Changes offers a graph of current staged, unstaged and untracked paths and one hop of source context. The graph begins with the most connected changed file. Every shown changed file opens its existing diff tab, including disconnected and deleted files. Renamed nodes display the old path and take import evidence from the current path. Unchanged nodes open in the file viewer. Each edge has a direction and one observed specifier with its source file and line.

A request shows up to 32 changed paths and 64 importer/target pairs. The source scan considers up to 1,200 Git-listed JavaScript and TypeScript files on Linux, with a 96 KiB per-file read cap and 12 MiB of total parsed source. It stops scheduling batches after six seconds. Coverage details identify partial scans and skipped files. The full change list stays available in Changes.

Resolution supports static relative imports and re-exports with a unique eligible working-tree path. The scan skips hidden paths, dependency directories, ambiguous resolutions, project aliases, dynamic imports, and historical source. Extensionless imports consider `.ts`, `.tsx`, `.d.ts`, `.js` and `.jsx` for files and directory indexes. Imports of `.mts`, `.cts`, `.mjs` and `.cjs` use explicit filenames. A unique declaration can be linked directly. Competing declarations and scripts are ambiguous and the graph omits those edges. Call analysis and committed branch comparisons are deferred.

## Acceptance criteria

- [x] The working-tree graph shows directed, evidenced imports and keeps disconnected changes selectable.
- [x] Deleted files and renames open real patches. Empty and partial graph states explain coverage.
- [x] The graph uses the existing device, checkout and file-read boundaries. Staging, unstaging and ordinary diff review work from Changes.
- [x] Unit tests cover real Git extraction and browser tests click through to real patches and source.
- [x] The production workspace reviews this feature’s own source delta against its verified base.

## Demo

The Chrome session used a fresh local data store and a checkout at upstream `51a50f96c41d03b4d227e8658783f283d6f8f9ab` with the 16 source, dependency and test files staged. Git confirmed that the staged patch matched the topic’s corresponding file delta byte-for-byte.

- [Graph overview](../docs/screenshots/connected-change-review-overview.png) shows `RepositoryPanel.tsx` importing the added `RepositoryChangeGraph.tsx` and the unchanged `RepositoryHistoryView.tsx`. The evidence shows the real specifiers at lines 12 and 13.
- [Selected diff](../docs/screenshots/connected-change-review-diff.png) shows the staged `RepositoryPanel` hunks. The `onSelect` handler drops its inline selection/open calls and uses the new `selectChangedFile(file)` function.

Clean Chrome sessions replayed the declaration and extensionless-suffix fixes against their staged deltas. Each replay produced the same 16 changed files, 23 edges and five skipped sources. The browser confirmed the pictured import evidence and statuses at `RepositoryPanel.tsx:11–13` and returned the same staged patch byte-for-byte. Both PNGs remain pinned to the original captures.

From a checkout of this topic branch, create a disposable review checkout at the base.

```sh
base=51a50f96c41d03b4d227e8658783f283d6f8f9ab
demo_root=$(mktemp -d)
git clone --no-local --single-branch --branch feat/connected-change-review --no-tags . "$demo_root/code-vis"
git -C "$demo_root/code-vis" switch --detach "$base"
git diff --binary "$base" HEAD -- src e2e test next.config.ts package.json package-lock.json |
  git -C "$demo_root/code-vis" apply --index
```

Build and run this topic’s CodeAI app on loopback with `CODEAI_REPOSITORIES_ROOT="$demo_root"` and a fresh `CODEAI_DATA_DIR`. Create a project attached to `code-vis` and open a new session. Choose **Repository → Changes → Connected review**. Click **RepositoryPanel.tsx** and inspect its staged Git patch. The demo uses no provider turns.

## Verification

- `npm run lint`, `CODEAI_DIST_DIR=.next-e2e npm run build`, and `git diff --cached --check` passed.
- The focused Vitest run passed 75 tests after the extensionless-suffix fix. Git extraction used real temporary repositories. It covered directed relative edges, ambiguity, links, parser failure, disconnected files, deletion, rename and clean/limited states.
- The production Chrome run passed 39 tests across connected review, the repository panel, Git workflow and the file viewer. The Git regression for extensionless suffixes failed before the fix on direct and directory-index edges, then passed with explicit import evidence and the extensionless declaration intact. Chrome confirmed that the ambiguous JavaScript file and implicit `.mjs` target stay out of the graph while source and patch navigation work.
- The original full Vitest run with inherited `CODEAI_*` variables removed for the test subprocess had 2,401 passes and five failures. The same assertions reproduced on the verified baseline in `autoArchiveSessions`, `designTokens`, `sessionStore`, `visualLanguage` and `workspaceStreamAuth`. The baseline full run had 2,392 passes and nine failures. An earlier run with inherited installation settings had 2,337 passes, 69 failures and two unhandled errors.
- Independent review found and prompted fixes for ambiguous JS/TS targets and per-file parser failures. Live paired-machine delivery and non-Linux graph reads were outside this verification.

```sh
python3 -c 'import os, sys; os.execvpe("npm", ["npm", "test", "--", *sys.argv[1:]], {k: v for k, v in os.environ.items() if not k.startswith("CODEAI_")})' test/gitChangeGraph.test.ts test/gitChangeGraphRoute.test.ts test/gitRepository.test.ts test/gitIndex.test.ts test/gitChangesRoute.test.ts test/repositoryFiles.test.ts test/repositoryFilesRoute.test.ts test/repositoryFileSearch.test.ts
CODEAI_DIST_DIR=.next-e2e CODEAI_ADDITIONAL_ORIGINS= CODEAI_E2E_PORT=3324 CODEAI_E2E_DATA_DIR="$(mktemp -d)" npx playwright test e2e/connected-change-review.spec.ts e2e/repository-panel.spec.ts e2e/git-flow.spec.ts e2e/file-review.spec.ts
python3 -c 'import os; os.execvpe("npm", ["npm", "test", "--", "--reporter=dot"], {k: v for k, v in os.environ.items() if not k.startswith("CODEAI_")})'
```
