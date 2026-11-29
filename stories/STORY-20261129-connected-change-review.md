# Story — Review a change from repository overview to patch

**Status:** Shipped · **Type:** Full-stack

## Motivation

Start with the full change before choosing a file. Reviewers can see which areas changed, where Git places their files, and which links among those areas have source evidence.

## Where the code is

- [RepositoryPanel.tsx:41](../src/features/repository/RepositoryPanel.tsx#L41) connects Changes, Connected review and file tabs.
- [RepositoryChangeGraph.tsx:40](../src/features/repository/RepositoryChangeGraph.tsx#L40) owns the change map, scope switches, drill-down and breadcrumbs.
- [RepositoryReviewTree.tsx:13](../src/features/repository/RepositoryReviewTree.tsx#L13) renders paged, expandable repository paths.
- [gitChangeGraph.ts:94](../src/server/repository/gitChangeGraph.ts#L94) reads the complete Git inventory and bounds the optional import scan.
- [gitBranchReview.ts:20](../src/server/repository/gitBranchReview.ts#L20) resolves the merge base and reads committed source and exact patches.

## Behavior and limits

The overview groups every changed Git path into collapsed repository folders and a root-files group. Folder totals include all descendants. Expanded groups show up to 24 children at a time, with a remaining count and a Show more action. Area links and unchanged context have separate controls. File and area tracing preserve the hierarchy, with a breadcrumb, Back one step and Overview.

Working tree uses staged, unstaged and untracked Git status. Branch uses an available local ref, its merge base and HEAD. Source evidence and patch reads use the commits pinned by the first response even after a ref moves. Branch patch tabs retain their comparison independently of working-tree tabs. Deleted, renamed, disconnected and binary files remain reachable. Exact Git patches are limited to 2 MiB and display Git's binary or rename metadata when appropriate.

Directional area links group confirmed changed-file import pairs by up to two repository directory levels. Expanding a link shows the importer, target, source line and specifier. Evidence is static JS/TS imports and re-exports. Supported aliases use a single local root `@/*` declaration from the same snapshot's `tsconfig.json` with no nested override. Calls, ambiguous imports, unsupported formats and historic relationships from removed code are unknown. Branch evidence reads HEAD source. Unchanged HEAD neighbors display evidence, and worktree neighbors can also open in the file viewer.

The Git inventory fails explicitly above its existing 5 MiB read budget. The evidence scan reads up to 1,200 sources, 96 KiB per file and 12 MiB in total. It stops scheduling batches after six seconds and keeps up to 64 changed-file pairs and 64 unchanged-context pairs. Evidence omissions leave the complete inventory available.

## Acceptance criteria

- [x] The first view shows the full delta in independently expandable areas, and confirmed cross-area import counts have drill-down evidence.
- [x] All Git change paths remain reachable past the former 32-file cap, including isolated paths, unsupported files, renames and deletions.
- [x] A clean branch compares merge-base to HEAD. Working-tree review and exact diff tabs remain available.
- [x] Browser tests trace from area to relationship to changed hunk, then return to the overview with expansion and visibility controls preserved.
- [x] Three browser captures demonstrate the current PR from a clean committed checkout.

## Demo and reproduction

The browser compared `origin/master` at `51a50f96c41d03b4d227e8658783f283d6f8f9ab` to clean topic snapshot `1f02158f39ac1ec3a1de9135d7f9d6be55d6d721` using the production build. The screenshot commit refreshed the demo assets and this story. Git confirmed the same 34 paths and statuses, source lines and selected patch at the published head.

1. [Collapsed overview](../docs/screenshots/connected-change-review-overview.png) shows 34 Git paths across six groups and four confirmed `src/app → src/server` imports.
2. [Trace an import](../docs/screenshots/connected-change-review-trace.png) follows `src/app/api/repository/diff/route.ts:3` to `src/server/repository/gitBranchReview.ts`, with the selected path and sibling groups in view.
3. [Selected branch diff](../docs/screenshots/connected-change-review-diff.png) shows the route's added `readGitBranchPatch` call and the old working-tree-only code it replaces. The response matched Git byte-for-byte.

From a clean checkout of `feat/connected-change-review` with a local `origin/master`, run the app and attach that checkout to a workspace. Choose **Repository → Changes → Connected review → Branch** and compare with `origin/master`. Expand **src/app → src/server**, trace `src/app/api/repository/diff/route.ts`, then choose **Open diff**. The Repository maximize control exposes the side-by-side map layout on desktop.

```sh
git diff -M --name-status origin/master...HEAD
git diff -M origin/master...HEAD -- src/app/api/repository/diff/route.ts
```

## Verification

- 109 focused Vitest tests passed. A real diverged base fixture checked the merge base, byte-identical committed patch, binary, deletion and rename patches. The evidence-budget test kept 71 files accessible after the confirmed-edge limit.
- 40 production Chrome tests passed. The clean branch browser corpus matched all 57 paths and statuses against Git after pagination, collapse, context toggling and trace restoration. The worktree browser journey covered existing staged, unstaged and file-pane behavior.
- The production build, `npm run lint`, and `git diff --check` passed.
- The full Vitest run had 2,409 passes and five failures. The same five reproduced on upstream master in `autoArchiveSessions`, `designTokens`, `sessionStore`, `visualLanguage` and `workspaceStreamAuth`.
- Independent review identified directory paging, in-flight ref movement and Git object type concerns. These are covered by the final checks. The branch demo ran in local Linux Chrome.

```sh
python3 -c 'import os, sys; os.execvpe("npm", ["npm", "test", "--", *sys.argv[1:]], {k: v for k, v in os.environ.items() if not k.startswith("CODEAI_")})' test/gitBranchReview.test.ts test/gitChangeGraph.test.ts test/gitChangeGraphRoute.test.ts test/gitHistory.test.ts test/gitRepository.test.ts test/gitIndex.test.ts test/gitChangesRoute.test.ts test/repositoryFiles.test.ts test/repositoryFilesRoute.test.ts test/repositoryFileSearch.test.ts test/repositoryFileTabs.test.ts test/activeFileContext.test.ts
CODEAI_DIST_DIR=.next-e2e npm run build
npm run lint
CODEAI_DIST_DIR=.next-e2e CODEAI_ADDITIONAL_ORIGINS= CODEAI_E2E_PORT=3324 CODEAI_E2E_DATA_DIR="$(mktemp -d)" npx playwright test e2e/connected-change-review.spec.ts e2e/repository-panel.spec.ts e2e/git-flow.spec.ts e2e/file-review.spec.ts
python3 -c 'import os; os.execvpe("npm", ["npm", "test", "--", "--reporter=dot"], {k: v for k, v in os.environ.items() if not k.startswith("CODEAI_")})'
```

## Exact patches and later-page traces

Branch patches match the selected file and both rename endpoints as exact Git paths. A former directory prefix contributes no descendant patches. Git still supplies quoting, renames, and binary metadata. Path names use the existing UTF-8 transport.

Tracing reveals the pages containing the target and its ancestors while retaining earlier pages. Gaps remain pageable. Back one step and Overview retain the revealed pages, and a file and a folder can occupy the same Git path without sharing an entry identity.

The Git fixtures reproduced both file/directory transitions before the fix. They verify rename-only patches, separately selectable descendants, and binary and rename metadata for special UTF-8 paths. The clean-branch browser fixture traces from an area link to a file and folder on page three, opens the exact patch, and confirms earlier pages persist after Back and Overview.

```sh
python3 -c 'import os, sys; os.execvpe("npm", ["npm", "test", "--", *sys.argv[1:]], {k: v for k, v in os.environ.items() if not k.startswith("CODEAI_")})' test/gitBranchReview.test.ts test/gitChangeGraph.test.ts test/gitChangeGraphRoute.test.ts test/gitHistory.test.ts test/gitRepository.test.ts test/gitIndex.test.ts test/gitChangesRoute.test.ts test/repositoryFiles.test.ts test/repositoryFilesRoute.test.ts test/repositoryFileSearch.test.ts test/repositoryFileTabs.test.ts test/activeFileContext.test.ts test/gitRead.test.ts
CODEAI_DIST_DIR=.next-e2e npm run build
npm run lint
CODEAI_DIST_DIR=.next-e2e CODEAI_ADDITIONAL_ORIGINS= CODEAI_E2E_PORT=3324 CODEAI_E2E_DATA_DIR="$(mktemp -d)" npx playwright test e2e/connected-change-review.spec.ts e2e/repository-panel.spec.ts e2e/git-flow.spec.ts e2e/file-review.spec.ts
```
