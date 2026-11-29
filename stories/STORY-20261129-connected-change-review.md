# Story — Review a change from repository overview to patch

**Status:** In progress · **Type:** Full-stack

## Motivation

Start with the full change before choosing a file. Reviewers should see which areas changed, where Git places their files, and which links among those areas have source evidence.

## Where the code is

- [RepositoryPanel.tsx:27](../src/features/repository/RepositoryPanel.tsx#L27) opens Connected review from Changes and owns workspace file-tab integration.
- [RepositoryChangeGraph.tsx:91](../src/features/repository/RepositoryChangeGraph.tsx#L91) owns the change overview and drill-down.
- [gitChangeGraph.ts:62](../src/server/repository/gitChangeGraph.ts#L62) bounds optional import evidence.
- [diff/route.ts:11](../src/app/api/repository/diff/route.ts#L11) authorizes Git patches for one changed path.

## Behavior and limits

Show the whole Git change set as collapsed repository folders and a root-files group. Count the descendant files independently of the import scan. Page large sibling lists with a visible remaining count. Keep the tree present when a reviewer expands a folder, traces a file or an import, or opens the patch. Return to the overview without discarding folder expansion. Keep unchanged neighbors and the area links independently toggleable.

Show directional counts of confirmed changed-to-changed imports between directory areas. Each row expands to the importer, target, source line and specifier. A file or area can reveal its incoming and outgoing evidence. An empty list means the scan found no supported edges. Other relationships remain unknown.

Use the existing staged, unstaged and untracked Git status for working-tree review. Branch review resolves a local base branch or remote-tracking ref and compares its merge base with HEAD. The selected comparison pins both commits for exact patches, and branch evidence reads committed source, including on dirty checkouts. Clean branch review requires neither staging nor source writes. Counts, patch membership and Git statuses come from Git. Rename paths come from the same comparison.

Evidence follows the existing conservative JS/TS import rules. CodeAI may additionally resolve a single root `@/*` map proved by the source snapshot's own `tsconfig.json`. Ambiguous paths, nested config, imports from removed code and calls remain outside the evidence. Bound source and edge reads independently of the change inventory, and report a failed inventory read explicitly.

## Acceptance criteria

- [ ] The first view shows the full delta in independently expandable areas, and confirmed cross-area import counts have drill-down evidence.
- [ ] All Git change paths remain reachable past the former 32-file cap, including isolated paths, unsupported files, renames and deletions.
- [ ] A clean branch compares merge-base to HEAD. Working-tree review and exact diff tabs remain available.
- [ ] Browser tests trace from area to relationship to changed hunk, then return to the overview with expansion and visibility controls preserved.
- [ ] Three real browser captures demonstrate the current PR from a clean committed checkout.

## How to verify

Open **Repository → Changes → Connected review**. Choose **Branch**, set the base and compare. Expand a repository area, reveal an import between changed areas, trace a changed file and open its Git patch. Compare the inventory with `git diff --name-status -M <base>...HEAD` and the selected patch with `git diff -M <base>...HEAD -- <path>`.
