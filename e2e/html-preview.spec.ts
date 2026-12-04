import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { CheckoutsResponse } from '../src/shared/types';
import { selectWorkspaceView } from './workspace-navigation';

const execute = promisify(execFile);
const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const design = (title: string) => `<!doctype html>
<html lang="en" data-design="demo">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="/html-preview-probe/stylesheet">
  <meta http-equiv="refresh" content="0; url=/html-preview-probe/redirect">
  <style>
    @import url('/html-preview-probe/import');
    [data-design="demo"] h1 { color: rgb(33, 75, 135); font-size: 40px; }
    @media (max-width: 550px) { [data-design="demo"] h1 { font-size: 24px; } }
    .spacer { height: 110vh; }
  </style>
</head>
<body>
  <h1>${title}</h1>
  <svg width="24" height="24" aria-label="Design icon"><defs><rect id="icon" width="20" height="20" /></defs><use href="#icon" /></svg>
  <img alt="Embedded pixel" src="${pixel}">
  <img alt="Separate image" src="/html-preview-probe/image">
  <script>document.body.dataset.scriptExecuted = 'yes'</script>
  <iframe src="/html-preview-probe/frame"></iframe>
  <a href="/html-preview-probe/link" onclick="document.body.dataset.scriptExecuted = 'yes'">Design link</a>
  <form action="/html-preview-probe/form"><button>Design action</button></form>
  <div class="spacer"></div>
  <p>End of design</p>
</body>
</html>`;

for (const { width, theme, filename } of [{ width: 1440, theme: 'light', filename: 'design.html' }, { width: 390, theme: 'dark', filename: 'design.HTM' }]) {
  test(`${theme} ${width}: preview the current HTML from Files and Changes`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(value => localStorage.setItem('code-ai:theme', value), theme);
    const repository = await mkdtemp(path.resolve('test/fixtures/projects/html-preview-'));
    const target = path.join(repository, filename);
    try {
      await execute('git', ['init', '-b', 'main'], { cwd: repository });
      await writeFile(target, '<h1>Staged design</h1>\n');
      await execute('git', ['add', filename], { cwd: repository });
      await writeFile(target, design('Working design'));

      const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
      const checkout = checkouts.find(item => item.name === path.basename(repository))!;
      const { project } = await (await request.post('/api/projects', { data: {
        name: checkout.name, checkoutIds: [checkout.id],
      } })).json();
      const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json();
      const previewRequests: string[] = [];
      await page.route('**/html-preview-probe/**', route => {
        previewRequests.push(route.request().url());
        return route.abort();
      });
      await page.goto(`/?session=${session.id}`);
      await selectWorkspaceView(page, 'Files', { ensureOpen: true });
      await page.getByRole('list', { name: 'Repository files', exact: true }).getByRole('button', { name: filename, exact: true }).click();

      const filePane = page.getByRole('region', { name: 'File view', exact: true });
      const active = filePane.getByRole('tabpanel');
      const iframe = active.locator('iframe[title="HTML preview"]');
      const preview = iframe.contentFrame();
      const heading = preview.getByRole('heading', { name: 'Working design', exact: true });
      await expect(heading).toHaveCSS('color', 'rgb(33, 75, 135)');
      await expect(iframe).toHaveAttribute('sandbox', '');
      expect(await iframe.evaluate(element => (element as HTMLIFrameElement).contentDocument)).toBeNull();
      await expect.poll(() => preview.getByAltText('Embedded pixel').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(1);
      expect(await preview.locator('svg use').evaluate(element => (element as SVGGraphicsElement).getBBox().width)).toBe(20);
      await preview.getByText('Design link', { exact: true }).click();
      await preview.getByRole('button', { name: 'Design action', exact: true }).click();
      await expect(heading).toBeVisible();
      await expect(preview.locator('body')).not.toHaveAttribute('data-script-executed');
      expect(previewRequests).toEqual([]);

      await filePane.getByRole('button', { name: 'Maximize File view' }).click();
      await expect(heading).toHaveCSS('font-size', width === 390 ? '24px' : '40px');
      await page.screenshot({ path: testInfo.outputPath('html-preview.png') });
      await preview.getByText('End of design', { exact: true }).scrollIntoViewIfNeeded();
      await expect(preview.getByText('End of design', { exact: true })).toBeInViewport();
      await filePane.getByRole('button', { name: 'Restore layout' }).click();
      await active.getByRole('button', { name: 'Source', exact: true }).click();
      await expect(active.getByLabel('File source')).toContainText('<h1>Working design</h1>');
      await active.getByRole('button', { name: 'Preview', exact: true }).click();
      await writeFile(target, design('Refreshed design'));
      await active.getByRole('button', { name: 'Refresh file', exact: true }).click();
      await expect(preview.getByRole('heading', { name: 'Refreshed design', exact: true })).toBeVisible();

      await selectWorkspaceView(page, /^Repository/);
      await page.locator('.repository-file').filter({ hasText: filename }).click();
      await expect(active.getByLabel('Unified diff').first()).toContainText('Staged design');
      await active.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(active.getByText('Current working-tree file', { exact: true })).toBeVisible();
      await expect(preview.getByRole('heading', { name: 'Refreshed design', exact: true })).toBeVisible();
      await rm(target);
      await active.getByRole('button', { name: 'Refresh file changes' }).click();
      await expect(active.getByText('Preview unavailable', { exact: true })).toBeVisible();
      await active.getByRole('button', { name: 'Diff', exact: true }).click();
      await expect(active.getByLabel('Unified diff').last()).toContainText('-<h1>Staged design</h1>');
      expect(previewRequests).toEqual([]);
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });
}
