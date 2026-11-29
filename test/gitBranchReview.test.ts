import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readGitChangeGraph } from '@/server/repository/gitChangeGraph';
import { readGitBranchFiles, readGitBranchPatch, resolveGitReviewComparison } from '@/server/repository/gitBranchReview';
import { parseGitNameStatus } from '@/server/repository/gitHistory';

let root: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
function write(file: string, text: string | Buffer) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}
function commit(message: string) {
  git('add', '.');
  git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.invalid', 'commit', '-qm', message);
  return git('rev-parse', 'HEAD').trim();
}
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'codeai-branch-review-'));
  git('init', '-q', '-b', 'main');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('inventories the whole merge-base delta and reads its pinned evidence and literal patches', async () => {
  write('tsconfig.json', '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}');
  write('src/client/view.ts', "import { format } from '@/server/format';\nexport const label = format('before');\n");
  write('src/server/format.ts', 'export const format = (name: string) => name;\n');
  write('docs/old [name].md', 'The content of this document stays the same.\n');
  write('docs/obsolete.md', 'Remove this document.\n');
  write('logo.bin', Buffer.from([0, 1, 2]));
  const base = commit('common ancestor');
  git('switch', '-qc', 'topic');
  write('src/client/view.ts', "// Label the input.\nimport { format } from '@/server/format';\nexport const label = format('after');\n");
  write('src/server/format.ts', 'export const format = (name: string) => name.toUpperCase();\n');
  git('mv', 'docs/old [name].md', 'docs/new [name].md');
  git('rm', 'docs/obsolete.md');
  write('logo.bin', Buffer.from([0, 3, 4]));
  for (let i = 0; i < 45; i++) write(`bulk/guide-${i}.md`, `Independent document ${i}\n`);
  const head = commit('topic');
  git('switch', '-q', 'main');
  write('base-only.md', 'The base tip has its own change.\n');
  commit('base advances');
  git('switch', '-q', 'topic');
  expect(git('status', '--porcelain')).toBe('');

  const overview = await readGitChangeGraph(root, { baseRef: 'main', summary: true });
  expect(overview.comparison).toEqual({ baseRef: 'main', base, head });
  expect(overview.edges).toEqual([]);
  const expected = parseGitNameStatus(git('diff', '-M', '--name-status', '-z', 'main...HEAD'));
  expect(overview.files.map(({ gitStatus, path, previousPath }) => ({
    status: gitStatus, path, ...(previousPath ? { previousPath } : {}),
  }))).toEqual(expected);
  expect(overview.files).toHaveLength(50);
  expect(overview.files.find(file => file.path === 'base-only.md')).toBeUndefined();

  // An in-flight evidence read keeps both original commits even if the base ref moves.
  git('branch', '-f', 'main', 'HEAD');
  write('src/client/view.ts', 'export const label = "only in the working tree";\n');
  const graph = await readGitChangeGraph(root, { comparison: overview.comparison });
  expect(graph.files).toEqual(overview.files);
  expect(graph.edges).toContainEqual({
    from: 'src/client/view.ts', to: 'src/server/format.ts', line: 2, specifier: '@/server/format',
  });
  const comparison = overview.comparison!;
  const commands = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--unified=3', base, head, '--'];
  expect((await readGitBranchPatch(root, comparison, 'src/client/view.ts'))?.committed)
    .toBe(git(...commands, 'src/client/view.ts'));
  expect((await readGitBranchPatch(root, comparison, 'docs/new [name].md'))?.committed)
    .toContain('rename from docs/old [name].md\nrename to docs/new [name].md');
  expect((await readGitBranchPatch(root, comparison, 'docs/obsolete.md'))?.committed).toContain('-Remove this document.');
  expect((await readGitBranchPatch(root, comparison, 'logo.bin'))?.committed).toContain('Binary files');
  expect(await readGitBranchPatch(root, comparison, 'base-only.md')).toBeUndefined();
  expect(git('status', '--porcelain')).toBe(' M src/client/view.ts\n');
}, 20_000);

it('rejects revision expressions and missing bases without touching Git state', async () => {
  write('readme.md', 'Initial state\n');
  const head = commit('initial');
  for (const ref of ['--all', 'main~1', 'main...HEAD', 'main^{tree}', 'missing']) {
    await expect(resolveGitReviewComparison(root, ref)).rejects.toThrow();
  }
  expect(await resolveGitReviewComparison(root, '')).toEqual({ baseRef: 'main', base: head, head });
  const tree = git('rev-parse', 'HEAD^{tree}').trim();
  await expect(readGitBranchPatch(root, { base: tree, head }, 'readme.md')).rejects.toThrow();
  expect(git('status', '--porcelain')).toBe('');
});

it.each(['file-to-directory', 'directory-to-file'] as const)('keeps the selected rename separate through a %s transition', async transition => {
  const forward = transition === 'file-to-directory';
  const from = forward ? 'docs' : 'README.md';
  const to = forward ? 'README.md' : 'docs';
  write(from, 'old index document\n');
  if (!forward) write('docs/guide.md', 'Separate guide\n');
  const base = commit('before transition');
  if (!forward) git('rm', 'docs/guide.md');
  git('mv', from, to);
  if (forward) write('docs/guide.md', 'Separate guide\n');
  const head = commit('after transition');

  expect(await readGitBranchFiles(root, { base, head })).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: to, previousPath: from, gitStatus: 'R100' }),
    expect.objectContaining({ path: 'docs/guide.md', gitStatus: forward ? 'A' : 'D' }),
  ]));
  const blocks = git('diff', '-M', '--unified=3', base, head).split(/(?=^diff --git )/m);
  expect(blocks).toHaveLength(2);
  expect((await readGitBranchPatch(root, { base, head }, to))?.committed)
    .toBe(blocks.find(block => block.includes('rename from ' + from + '\n')));
  expect((await readGitBranchPatch(root, { base, head }, 'docs/guide.md'))?.committed)
    .toBe(blocks.find(block => block.startsWith('diff --git a/docs/guide.md ')));
  expect(git('status', '--porcelain')).toBe('');
});

it('preserves Git quoting and binary metadata for exact paths with special characters', async () => {
  const from = ':odd [*]?é\\line\nfile';
  const to = '日本 [*]?.bin';
  const changed = '-payload ]?.bin';
  write(from, Buffer.from([0, 1, 2, 3]));
  write(changed, Buffer.from([0, 1, 2, 3]));
  const base = commit('binary base');
  git('mv', from, to);
  write(from + '/guide.md', 'Separate guide\n');
  write(changed, Buffer.from([0, 1, 3, 4]));
  const head = commit('binary topic');

  const blocks = git('diff', '-M', '--unified=3', base, head).split(/(?=^diff --git )/m);
  expect(blocks).toHaveLength(3);
  expect((await readGitBranchPatch(root, { base, head }, to))?.committed)
    .toBe(blocks.find(block => block.includes('similarity index 100%')));
  expect((await readGitBranchPatch(root, { base, head }, changed))?.committed)
    .toBe(blocks.find(block => block.includes('Binary files')));
});
