import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { readAtlasComparison, readAtlasExcerpt } from '@/server/repository/gitAtlas';
import { architectureManifestSchema } from '@/shared/architectureAtlas';
import { machineOperationAllowed } from '@/server/machines/machineRoutePolicy';

const execute = promisify(execFile);
const base = 'd634799960fac17d1d28413a722c130562711490';
const head = '2ba5e978840bf15d9d204f872b4bdb0acaf15833';
const callPath = 'src/features/shell/AppShell.tsx';
const routePath = 'src/app/api/agent/run-now/route.ts';
let root: string;

async function git(cwd: string, ...args: string[]) {
  return (await execute('git', ['-c', 'user.name=Atlas', '-c', 'user.email=atlas@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd })).stdout;
}

async function fixture() {
  const cwd = await mkdtemp(path.join(root, 'checkout-'));
  await git(cwd, 'init', '-q', '-b', 'main');
  return cwd;
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codeai-git-atlas-'));
  vi.stubEnv('CODEAI_DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('CODEAI_WORKTREES_ROOT', path.join(root, 'managed'));
  vi.stubEnv('CODEAI_DOCKER_ENABLED', 'false');
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('maps exact touched spans in all 24 historical paths and keeps unassigned work', async () => {
  const comparison = await readAtlasComparison(process.cwd(), 'd634799', '2ba5e97');
  expect(comparison).toMatchObject({ base, head, deferred: false });
  const paths = (await git(process.cwd(), 'diff', '--name-only', '-z', base, head)).split('\0').filter(Boolean);
  expect(comparison.files.map(file => file.path)).toEqual(paths);
  expect(paths).toHaveLength(24);
  expect(comparison.components.map(component => component.id)).toEqual(expect.arrayContaining(['canvas', 'storage', 'providers', 'git']));
  const shell = comparison.files.find(file => file.path === callPath)!;
  expect(shell.hunks[0].mapped).toEqual(['workbench', 'run-now-http']);
  // Another hunk in the same file changes a prop, away from the reviewed HTTP call.
  expect(shell.hunks[1].mapped).toEqual(['workbench']);
  const route = comparison.files.find(file => file.path === routePath)!;
  expect(route.hunks[0].mapped).toEqual(expect.arrayContaining(['api', 'run-now-http', 'run-now-dispatch']));
  expect(comparison.files.find(file => file.path === 'AGENTS.md')!.hunks.every(hunk => hunk.mapped.length === 0)).toBe(true);

  const edge = comparison.edges.find(item => item.id === 'run-now-http')!;
  expect(edge.evidence).toMatchObject({ revision: head, source: { path: callPath }, target: { path: routePath } });
  for (const [point, snippet] of [['source', "fetch(machineApiPath('/api/agent/run-now'"],
    ['target', 'await runRegistry.runNow(runId)'], ['routing', 'machineId === localMachineId']] as const) {
    expect((await readAtlasExcerpt(process.cwd(), base, head, { kind: 'evidence', revision: head, edge: edge.id, point })).text).toContain(snippet);
  }
  const scheduler = comparison.files.find(file => file.path === 'test/runScheduler.test.ts')!;
  const hunk = scheduler.hunks.find(item => item.mapped.includes('runs'))!;
  expect((await readAtlasExcerpt(process.cwd(), base, head, { kind: 'patch', file: scheduler.id, anchor: hunk.id })).text)
    .toContain('toEqual({ ok: true, queued: true })');
});

it('rejects stale source and patch anchors even when familiar route text remains', async () => {
  const cwd = await fixture();
  await git(cwd, 'fetch', '--quiet', '--no-tags', process.cwd(), head);
  await git(cwd, 'checkout', '--quiet', '--detach', head);
  const original = await readAtlasComparison(cwd, base, head);
  const route = original.files.find(file => file.path === routePath)!;
  await writeFile(path.join(cwd, routePath), "/* POST /api/agent/run-now */\nexport const POST = () => new Response('placeholder');\n");
  await git(cwd, 'commit', '-qam', 'Replace the endpoint while leaving a suggestive comment');
  const changed = await readAtlasComparison(cwd, base, 'HEAD');
  expect(changed.edges.find(edge => edge.id === 'run-now-http')?.evidence).toBeUndefined();
  expect(changed.files.find(file => file.path === routePath)?.hunks[0].mapped).not.toContain('run-now-http');
  await expect(readAtlasExcerpt(cwd, base, changed.head, { kind: 'evidence', revision: changed.head, edge: 'run-now-http', point: 'target' }))
    .rejects.toThrow('drifted');
  await expect(readAtlasExcerpt(cwd, base, head, { kind: 'patch', file: route.id, anchor: 'a'.repeat(64) })).rejects.toThrow('drifted');
  await expect(readAtlasComparison(cwd, '--help', 'HEAD')).rejects.toThrow('local ref or commit ID');
});

it('compares clean refs and accounts for binary, rename, deletion, and type changes', async () => {
  const cwd = await fixture();
  await writeFile(path.join(cwd, 'old [name].txt'), 'same\n');
  await writeFile(path.join(cwd, 'deleted.txt'), 'went away\n');
  await symlink('deleted.txt', path.join(cwd, 'type.txt'));
  await writeFile(path.join(cwd, 'directory'), 'used to be a file\n');
  await git(cwd, 'add', '.');
  await git(cwd, 'commit', '-qm', 'Base');
  await git(cwd, 'switch', '-qc', 'review');
  await git(cwd, 'mv', 'old [name].txt', 'new\nname.txt');
  await rm(path.join(cwd, 'type.txt'));
  await writeFile(path.join(cwd, 'type.txt'), 'Type change\n');
  await writeFile(path.join(cwd, 'image.bin'), Buffer.from([0, 2, 255]));
  await git(cwd, 'rm', 'deleted.txt', 'directory');
  await mkdir(path.join(cwd, 'directory'));
  await writeFile(path.join(cwd, 'directory', 'child.txt'), 'new child\n');
  await git(cwd, 'add', '.');
  await git(cwd, 'commit', '-qm', 'Review');
  expect(await git(cwd, 'status', '--porcelain')).toBe('');
  const comparison = await readAtlasComparison(cwd, 'main', 'review');
  expect(comparison.components).toEqual([]);
  expect(comparison.files).toMatchObject([
    { path: 'deleted.txt', status: 'D' },
    { path: 'directory', status: 'D' },
    { path: 'directory/child.txt', status: 'A' },
    { path: 'image.bin', status: 'A', additions: null, deletions: null },
    { path: 'new\nname.txt', previousPath: 'old [name].txt', status: 'R100' },
    { path: 'type.txt', status: 'T' },
  ]);
  const deleted = comparison.files[1];
  expect((await readAtlasExcerpt(cwd, comparison.base, comparison.head,
    { kind: 'patch', file: deleted.id, anchor: deleted.hunks[0].id })).text).toContain('-used to be a file');
  for (const [file, expected] of [[comparison.files[3], 'Binary files'], [comparison.files[4], 'rename from']] as const) {
    const result = await readAtlasExcerpt(cwd, comparison.base, comparison.head, { kind: 'patch', file: file.id, anchor: file.patchId! });
    expect(result.text).toContain(expected);
  }
  await writeFile(path.join(cwd, 'type.txt'), 'dirty worktree\n');
  await git(cwd, 'config', 'diff.suppressBlankEmpty', 'true');
  expect(await readAtlasComparison(cwd, comparison.base, comparison.head)).toEqual(comparison);
  expect(await readAtlasComparison(cwd, 'review', 'review')).toMatchObject({ files: [], deferred: false });
});

it('keeps the full inventory if the patch index is too large', async () => {
  const cwd = await fixture();
  await git(cwd, 'commit', '-qm', 'Empty base', '--allow-empty');
  await writeFile(path.join(cwd, 'big.txt'), 'long line of actual committed source\n'.repeat(130_000));
  await writeFile(path.join(cwd, 'small.txt'), 'readable\n');
  await git(cwd, 'add', '.');
  await git(cwd, 'commit', '-qm', 'Two paths');
  const result = await readAtlasComparison(cwd, 'HEAD^', 'HEAD');
  expect(result.deferred).toBe(true);
  expect(result.files.map(file => file.path)).toEqual(['big.txt', 'small.txt']);
  const small = result.files[1];
  const excerpt = await readAtlasExcerpt(cwd, result.base, result.head, { kind: 'patch', file: small.id, anchor: 'file' });
  expect(excerpt.text).toContain('+readable');
  expect(excerpt.digest).toMatch(/^[a-f0-9]{64}$/);
  await writeFile(path.join(cwd, '.gitattributes'), 'small.txt -diff\n');
  await expect(readAtlasExcerpt(cwd, result.base, result.head,
    { kind: 'patch', file: small.id, anchor: excerpt.digest! })).rejects.toThrow('drifted');
  await expect(readAtlasExcerpt(cwd, result.base, result.head, { kind: 'patch', file: result.files[0].id, anchor: 'file' }))
    .rejects.toThrow('read limit');
});

it('validates declarative architecture and limits gateway access to the read operation', () => {
  const components = [{ id: 'browser', name: 'Browser', role: 'Review' }];
  expect(architectureManifestSchema.safeParse({ components, edges: [] }).success).toBe(true);
  expect(architectureManifestSchema.safeParse({ components: [...components, ...components], edges: [] }).success).toBe(false);
  expect(architectureManifestSchema.safeParse({ components, edges: [{ id: 'http', from: 'browser', to: 'missing', kind: 'http',
    method: 'GET', route: '/api/test', proofs: [], patch: '+fake' }] }).success).toBe(false);
  expect(machineOperationAllowed('GET', ['repository', 'atlas'])).toBe(true);
  expect(machineOperationAllowed('POST', ['repository', 'atlas'])).toBe(false);
});
