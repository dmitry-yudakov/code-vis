import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { CheckoutsResponse } from '../src/shared/types';
import { selectWorkspaceView } from './workspace-navigation';

const execute = promisify(execFile);

test('reviews working-tree imports and clicks through to real patches and source', async ({ page, request }) => {
  await page.setViewportSize({ width: 1720, height: 1040 });
  const root = await mkdtemp(path.resolve('test/fixtures/projects/change-review-'));
  const git = (...args: string[]) => execute('git', args, { cwd: root });
  const write = (name: string, text: string) => writeFile(path.join(root, name), text);
  const moduleImports = "import { value } from './helper';\nimport './model';\nimport './runtime';\n";
  try {
    await git('init', '-q', '-b', 'main');
    await Promise.all([
      write('changed.ts', `${moduleImports}export const total = value;\n`),
      write('model.d.ts', 'export const declared: string;\n'),
      write('model.js', 'export const declared = "runtime";\n'),
      write('runtime.mjs', 'export const runtime = true;\n'),
      write('helper.ts', 'export const value = 20;\n'),
      write('importer.ts', "// Consumer of the changed module.\nexport { total } from './changed';\n"),
      write('removed.ts', 'export const obsolete = 42;\n'),
      write('unrelated.txt', 'before\n'),
    ]);
    await git('add', '.');
    await git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.invalid', 'commit', '-qm', 'base');

    const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
    const checkoutId = checkouts.find(checkout => checkout.name === path.basename(root))!.id;
    const { project } = await (await request.post('/api/projects', { data: { name: 'Connected review', checkoutIds: [checkoutId] } })).json();
    const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json();

    await page.goto(`/?session=${session.id}`);
    await selectWorkspaceView(page, /^Repository/, { ensureOpen: true });
    await page.getByRole('button', { name: 'Connected review', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Connected change review', exact: true });
    await expect(panel.getByText('No uncommitted changes.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Changes', exact: true })).toBeFocused();

    await write('changed.ts', `${moduleImports}export const total = value + 1;\n`);
    await write('unrelated.txt', 'after\n');
    await git('rm', 'removed.ts');
    await page.getByRole('button', { name: 'Refresh Git status', exact: true }).click();
    const imports = panel.getByRole('region', { name: 'Direct imports', exact: true });
    const changes = panel.getByRole('navigation', { name: 'Changed files in graph' });
    await expect(imports).toContainText('↑ Import this file');
    await expect(imports).toContainText('importer.ts:2 · ./changed');
    await expect(imports).toContainText('↓ This file imports');
    await expect(imports).toContainText('changed.ts:1 · ./helper');
    await expect(imports.getByRole('button', { name: 'Open source for model.js', exact: true })).toHaveCount(0);
    await expect(imports.getByRole('button', { name: 'Open source for runtime.mjs', exact: true })).toHaveCount(0);
    await expect(imports.getByText('unchanged', { exact: true })).toHaveCount(2);
    await imports.getByRole('button', { name: 'Open source for importer.ts', exact: true }).click();
    await expect(page.locator('.repository-file-viewer')).toContainText("export { total } from './changed';");

    await changes.getByRole('button', { name: 'Review changed.ts', exact: true }).focus();
    await page.keyboard.press('Enter');
    const diff = page.getByRole('region', { name: 'Changes in changed.ts', exact: true });
    await expect(diff.getByLabel('Unified diff').locator('.removal')).toHaveText('-export const total = value;');
    await expect(diff.getByLabel('Unified diff').locator('.addition')).toHaveText('+export const total = value + 1;');

    await changes.getByRole('button', { name: 'Review unrelated.txt', exact: true }).click();
    await expect(imports).toContainText('No supported direct imports found for this file.');
    await expect(page.getByRole('region', { name: 'Changes in unrelated.txt', exact: true }).getByLabel('Unified diff')).toContainText('+after');

    await changes.getByRole('button', { name: 'Review removed.ts', exact: true }).click();
    await expect(imports).toContainText('Deleted file.');
    await expect(page.getByRole('region', { name: 'Changes in removed.ts', exact: true }).getByLabel('Unified diff')).toContainText('-export const obsolete = 42;');

    await page.getByRole('button', { name: 'Back to Changes', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Connected review', exact: true })).toBeFocused();
    await expect(page.locator('.repository-file').filter({ hasText: 'removed.ts' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Unstage removed.ts', exact: true })).toBeEnabled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
