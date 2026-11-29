import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { CheckoutsResponse } from '../src/shared/types';
import { selectWorkspaceView } from './workspace-navigation';

const execute = promisify(execFile);

async function fixture(run: (root: string, git: (...args: string[]) => Promise<string>, write: (file: string, value: string | Buffer) => Promise<void>, commit: () => Promise<void>) => Promise<void>) {
  const root = await mkdtemp(path.resolve('test/fixtures/projects/change-review-'));
  const git = async (...args: string[]) => (await execute('git', args, { cwd: root })).stdout;
  const write = async (file: string, value: string | Buffer) => {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, value);
  };
  const commit = async () => {
    await git('add', '.');
    await git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.invalid', 'commit', '-qm', 'test change');
  };
  try {
    await git('init', '-q', '-b', 'main');
    await run(root, git, write, commit);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function openReview(page: Page, request: APIRequestContext, root: string) {
  await page.setViewportSize({ width: 1720, height: 1040 });
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const checkoutId = checkouts.find(checkout => checkout.name === path.basename(root))!.id;
  const { project } = await (await request.post('/api/projects', { data: { name: 'Connected review', checkoutIds: [checkoutId] } })).json();
  const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json();
  await page.goto(`/?session=${session.id}`);
  await selectWorkspaceView(page, /^Repository/, { ensureOpen: true });
  await page.getByRole('button', { name: 'Connected review', exact: true }).click();
  return page.getByRole('region', { name: 'Connected change review', exact: true });
}

test('retains the working-tree review and opens real source and patches', async ({ page, request }) => {
  await fixture(async (root, git, write, commit) => {
    const imports = "import { value } from './helper';\nimport './model';\nimport './runtime';\n";
    await Promise.all([
      write('changed.ts', `${imports}export const total = value;\n`),
      write('model.d.ts', 'export const declared: string;\n'),
      write('model.js', 'export const declared = "runtime";\n'),
      write('runtime.mjs', 'export const runtime = true;\n'),
      write('helper.ts', 'export const value = 20;\n'),
      write('importer.ts', "// Consumer of the changed module.\nexport { total } from './changed';\n"),
      write('removed.ts', 'export const obsolete = 42;\n'),
      write('unrelated.txt', 'before\n'),
    ]);
    await commit();

    const panel = await openReview(page, request, root);
    await expect(panel.getByText('No uncommitted changes.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Changes', exact: true })).toBeFocused();
    await write('changed.ts', `${imports}export const total = value + 1;\n`);
    await write('unrelated.txt', 'after\n');
    await git('rm', 'removed.ts');
    await page.getByRole('button', { name: 'Refresh Git status', exact: true }).click();
    const tree = panel.getByRole('navigation', { name: 'Changed files' });
    await tree.getByRole('button', { name: 'Repository root, 3 changed files', exact: true }).click();
    await tree.getByRole('button', { name: 'Review changed.ts', exact: true }).click();

    const focus = panel.getByRole('region', { name: 'Review focus' });
    const evidence = focus.getByRole('region', { name: 'Direct imports' });
    await expect(evidence).toContainText('No supported imports confirmed in this view.');
    await panel.getByRole('checkbox', { name: 'Unchanged context' }).check();
    await expect(evidence).toContainText('Incoming imports');
    await expect(evidence).toContainText('Outgoing imports');
    await expect(evidence).toContainText('importer.ts:2 → changed.ts');
    await expect(evidence).toContainText('changed.ts:1 → helper.ts');
    await expect(evidence).not.toContainText(/model\.js|runtime\.mjs/);
    await evidence.getByRole('button', { name: 'Open source for importer.ts:2', exact: true }).click();
    await expect(page.locator('.repository-file-viewer')).toContainText("export { total } from './changed';");

    await focus.getByRole('button', { name: 'Open diff', exact: true }).click();
    const patch = page.getByRole('region', { name: 'Changes in changed.ts', exact: true }).getByLabel('Unified diff');
    await expect(patch.locator('.removal')).toHaveText('-export const total = value;');
    await expect(patch.locator('.addition')).toHaveText('+export const total = value + 1;');

    await tree.getByRole('button', { name: 'Review unrelated.txt', exact: true }).click();
    await expect(evidence).toContainText('No supported imports confirmed in this view.');
    await focus.getByRole('button', { name: 'Open diff', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Changes in unrelated.txt', exact: true }).getByLabel('Unified diff')).toContainText('+after');

    await tree.getByRole('button', { name: 'Review removed.ts', exact: true }).click();
    await expect(focus).toContainText('deleted');
    await focus.getByRole('button', { name: 'Open diff', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Changes in removed.ts', exact: true }).getByLabel('Unified diff'))
      .toContainText('-export const obsolete = 42;');
    await page.getByRole('button', { name: 'Back to Changes', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Connected review', exact: true })).toBeFocused();
    await expect(page.locator('.repository-file').filter({ hasText: 'removed.ts' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Unstage removed.ts', exact: true })).toBeEnabled();
  });
});

test('explores every path in a clean branch delta and follows changed-area evidence to a pinned diff', async ({ page, request }) => {
  await fixture(async (root, git, write, commit) => {
    await Promise.all([
      write('tsconfig.json', '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}'),
      write('src/client/view.ts', "import { label } from '@/server/format';\nimport { prefix } from '@/server/helper';\nexport const title = prefix + label('old');\n"),
      write('src/server/format.ts', 'export const label = (value: string) => value;\n'),
      write('src/server/helper.ts', 'export const prefix = "Project ";\n'),
      write('docs/old name.md', 'An unchanged body for the rename.\n'),
      write('docs/obsolete.md', 'Delete this old document.\n'),
      write('logo.bin', Buffer.from([0, 1, 2])),
    ]);
    await commit();
    await git('switch', '-qc', 'topic');
    await Promise.all([
      write('src/client/view.ts', "import { label } from '@/server/format';\nimport { prefix } from '@/server/helper';\nexport const title = prefix + label('new');\n"),
      write('src/server/format.ts', 'export const label = (value: string) => value.toUpperCase();\n'),
      write('logo.bin', Buffer.from([0, 3, 4])),
      write('constructor/location.md', 'A normal directory name in Git.\n'),
      ...Array.from({ length: 51 }, (_, index) => write(`bulk/change-${index}.md`, `Independent change ${index}\n`)),
    ]);
    await git('mv', 'docs/old name.md', 'docs/new name.md');
    await git('rm', 'docs/obsolete.md');
    await commit();
    const head = (await git('rev-parse', 'HEAD')).trim();
    const base = (await git('merge-base', 'main', 'HEAD')).trim();
    expect(await git('status', '--porcelain')).toBe('');
    const records = (await git('diff', '-M', '--name-status', '-z', 'main...HEAD')).split('\0');
    const expected = new Map<string, string>();
    for (let index = 0; index < records.length - 1;) {
      const status = records[index++];
      const first = records[index++];
      const from = status.startsWith('R') ? first : undefined;
      const current = from ? records[index++] : first;
      const label = ({ A: 'added', D: 'deleted', M: 'modified', R: 'renamed' } as Record<string, string>)[status[0]];
      expected.set(current, from ? `${label}, from ${from}` : label);
    }
    expect(expected.size).toBe(57);

    const panel = await openReview(page, request, root);
    await panel.getByRole('button', { name: 'Branch', exact: true }).click();
    await expect(panel.getByText(`${expected.size} changed files`, { exact: true })).toBeVisible();
    await expect(panel.locator('[aria-label="Pinned comparison"]')).toHaveAttribute('title', `Merge base ${base} → HEAD ${head}`);
    const tree = panel.getByRole('navigation', { name: 'Changed files' });
    const dirs = tree.getByRole('button', { name: /, \d+ changed files$/ });
    await expect(dirs).toHaveCount(5);
    await expect(tree.getByRole('button', { name: /^Review / })).toHaveCount(0);
    await expect(panel.getByRole('region', { name: 'Review focus' })).toHaveCount(0);

    for (const dir of ['Repository root', 'bulk', 'constructor', 'docs', 'src', 'src/client', 'src/server']) {
      await tree.getByRole('button', { name: new RegExp(`^${dir}, \\d+ changed files$`) }).click();
    }
    const more = tree.getByRole('button', { name: 'Show more in bulk' });
    await more.click();
    await more.click();
    const files = tree.getByRole('button', { name: /^Review / });
    await expect(files).toHaveCount(expected.size);
    const visible = new Map(await files.evaluateAll(buttons => buttons.map(button => [
      button.getAttribute('aria-label')!.slice('Review '.length), button.getAttribute('aria-description')!,
    ] as const)));
    expect(visible).toEqual(expected);

    const bulk = tree.getByRole('button', { name: 'bulk, 51 changed files', exact: true });
    await bulk.click();
    await expect(tree.getByRole('button', { name: 'Review docs/new name.md', exact: true })).toBeVisible();
    await bulk.click();
    await expect(files).toHaveCount(expected.size);
    await bulk.click();

    const area = panel.getByRole('region', { name: 'Imports between changed areas' });
    const link = area.getByRole('button', { name: 'src/client imports src/server, 1 confirmed link', exact: true });
    await link.click();
    await expect(area).toContainText('src/client/view.ts:1 → src/server/format.ts');
    await panel.getByRole('checkbox', { name: 'Area links' }).uncheck();
    await expect(area).toBeHidden();
    await expect(tree.getByRole('button', { name: 'Review src/client/view.ts', exact: true })).toBeVisible();
    await panel.getByRole('checkbox', { name: 'Area links' }).check();
    await expect(link).toHaveAttribute('aria-expanded', 'true');

    await area.getByRole('button', { name: 'Trace src/client/view.ts:1', exact: true }).click();
    const focus = panel.getByRole('region', { name: 'Review focus' });
    await expect(focus.getByRole('navigation', { name: 'Review breadcrumb' })).toContainText('view.ts');
    await expect(focus).not.toContainText('src/server/helper.ts');
    await panel.getByRole('checkbox', { name: 'Unchanged context' }).check();
    await expect(focus).toContainText('src/server/helper.ts');
    await focus.getByRole('button', { name: 'Trace src/server/format.ts', exact: true }).click();
    await expect(focus).toContainText('Incoming imports');
    await focus.getByRole('button', { name: 'Open diff', exact: true }).click();
    const diff = page.getByRole('region', { name: 'Changes in src/server/format.ts', exact: true });
    await expect(diff).toContainText('Branch comparison');
    await expect(diff.locator('.addition')).toHaveText('+export const label = (value: string) => value.toUpperCase();');

    await focus.getByRole('button', { name: 'Back one step', exact: true }).click();
    await expect(tree.getByRole('button', { name: 'Review src/client/view.ts', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await focus.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(focus).toHaveCount(0);
    await expect(tree.getByRole('button', { name: 'Review src/server/format.ts', exact: true })).toBeVisible();
    await expect(link).toHaveAttribute('aria-expanded', 'true');
    await expect(diff).toBeVisible();
    expect(await git('status', '--porcelain')).toBe('');
  });
});

test('reveals a traced file and folder on later pages without losing existing pages', async ({ page, request }) => {
  await fixture(async (root, git, write, commit) => {
    const importer = 'src/client/view.ts';
    const directory = 'src/server/zz-target';
    const target = directory + '/zz-format.ts';
    const importLine = "import { format } from '../server/zz-target/zz-format';\n";
    await Promise.all([
      write('docs/shape', 'Old standalone document.\n'),
      write(importer, importLine + "export const label = format('before');\n"),
      write(target, 'export const format = (value: string) => value;\n'),
    ]);
    await commit();
    await git('switch', '-qc', 'topic');
    await git('rm', 'docs/shape');
    const suffix = (index: number) => String(index).padStart(2, '0');
    await Promise.all([
      write(importer, importLine + "export const label = format('after');\n"),
      write(target, 'export const format = (value: string) => value.toUpperCase();\n'),
      ...Array.from({ length: 50 }, (_, index) => write(`src/server/folder-${suffix(index)}/guide.md`, 'Later directory test.\n')),
      ...Array.from({ length: 50 }, (_, index) => write(`${directory}/page-${suffix(index)}.md`, 'Later file test.\n')),
      write('docs/shape/guide.md', 'New directory content.\n'),
      ...Array.from({ length: 28 }, (_, index) => write(`docs/keep-${suffix(index)}.md`, 'Independent area.\n')),
    ]);
    await commit();

    const panel = await openReview(page, request, root);
    await panel.getByRole('button', { name: 'Branch', exact: true }).click();
    const tree = panel.getByRole('navigation', { name: 'Changed files' });
    const folder = (name: string, total: number) => tree.getByRole('button', { name: `${name}, ${total} changed files`, exact: true });
    const file = (path: string) => tree.getByRole('button', { name: `Review ${path}`, exact: true });
    await folder('docs', 30).click();
    await tree.getByRole('button', { name: 'Show more in docs', exact: true }).click();
    await expect(folder('docs/shape', 1)).toBeVisible();
    await expect(file('docs/shape')).toHaveAttribute('aria-description', 'deleted');
    await folder('src', 102).click();
    await folder('src/server', 101).click();
    await tree.getByRole('button', { name: 'Show more in src/server', exact: true }).click();
    await expect(folder(directory, 51)).toHaveCount(0);
    await expect(folder('src/server/folder-47', 1)).toBeVisible();

    const links = panel.getByRole('region', { name: 'Imports between changed areas' });
    await links.getByRole('button', { name: 'src/client imports src/server, 1 confirmed link', exact: true }).click();
    await links.getByRole('button', { name: `Trace ${importer}:1`, exact: true }).click();
    const focus = panel.getByRole('region', { name: 'Review focus' });
    await focus.getByRole('button', { name: `Trace ${target}`, exact: true }).click();
    await expect(folder(directory, 51)).toHaveAttribute('aria-expanded', 'true');
    await expect(file(target)).toHaveAttribute('aria-pressed', 'true');
    await expect(file(directory + '/page-27.md')).toHaveCount(0);
    await expect(file('docs/keep-27.md')).toBeVisible();
    await expect(folder('src/server/folder-47', 1)).toBeVisible();

    await focus.getByRole('button', { name: 'Open diff', exact: true }).click();
    const diff = page.getByRole('region', { name: `Changes in ${target}`, exact: true });
    await expect(diff.locator('.addition')).toContainText('value.toUpperCase()');
    await focus.getByRole('button', { name: 'Back one step', exact: true }).click();
    await expect(file(importer)).toHaveAttribute('aria-pressed', 'true');
    await expect(file(target)).toHaveAttribute('aria-pressed', 'false');
    await focus.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(focus).toHaveCount(0);
    await expect(file(target)).toBeVisible();
    await expect(file('docs/keep-27.md')).toBeVisible();
    await expect(folder('src/server/folder-47', 1)).toBeVisible();
    await expect(folder('docs/shape', 1)).toBeVisible();
    await expect(file('docs/shape')).toHaveAttribute('aria-description', 'deleted');
    await expect(diff).toBeVisible();
    expect(await git('status', '--porcelain')).toBe('');
  });
});
