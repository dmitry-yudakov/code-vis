import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { AtlasComparison } from '../src/shared/architectureAtlas';
import type { CheckoutsResponse } from '../src/shared/types';
import { selectWorkspaceView } from './workspace-navigation';

const exec = promisify(execFile);
const historical = { base: 'd634799960fac17d1d28413a722c130562711490', head: '2ba5e978840bf15d9d204f872b4bdb0acaf15833' };
const appShell = 'src/features/shell/AppShell.tsx';
const runNow = 'src/app/api/agent/run-now/route.ts';
const scheduler = 'test/runScheduler.test.ts';
const registry = 'src/server/runs/runRegistry.ts';
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout;

async function cleanCheckout(head: string) {
  const cwd = await mkdtemp(path.resolve('test/fixtures/projects/atlas-'));
  await git(process.cwd(), 'clone', '--quiet', '--shared', '--no-checkout', process.cwd(), cwd);
  await git(cwd, 'checkout', '--quiet', '--detach', head);
  return cwd;
}

async function openAtlas(page: Page, request: APIRequestContext, cwd: string, theme = 'dark') {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.addInitScript(value => localStorage.setItem('code-ai:theme', value), theme);
  const { checkouts } = await (await request.get('/api/checkouts')).json() as CheckoutsResponse;
  const checkoutId = checkouts.find(checkout => checkout.name === path.basename(cwd))!.id;
  const { project } = await (await request.post('/api/projects', { data: { name: 'CodeAI review', checkoutIds: [checkoutId] } })).json();
  const { session } = await (await request.post('/api/sessions', { data: { projectId: project.id, provider: 'claude' } })).json();
  await page.goto('/?session=' + session.id);
  await selectWorkspaceView(page, /^Repository/, { ensureOpen: true });
  await page.getByRole('button', { name: 'Open architecture change atlas' }).click();
  return {
    checkoutId,
    dialog: page.getByRole('dialog', { name: 'Architecture change atlas' }),
    architecture: page.getByRole('region', { name: 'System architecture' }),
    overlay: page.getByRole('region', { name: 'Change overlay' }),
    shelf: page.getByRole('region', { name: 'Pinned excerpts', exact: true }),
  };
}

function group(overlay: Locator, name: string) {
  return overlay.locator('summary').filter({ hasText: new RegExp('^' + name) }).locator('..');
}

async function pinFrom(group: Locator, file: string, anchor?: string) {
  const summary = group.locator('summary').filter({ hasText: file });
  await summary.click();
  const row = summary.locator('..');
  await (anchor ? row.getByRole('button', { name: 'Pin ' + file + ' ' + anchor, exact: true })
    : row.getByRole('button', { name: 'Pin ' + file, exact: false }).first()).click();
}

function pinPanel(shelf: Locator, filename: string) {
  return shelf.locator('section[aria-label^="' + filename + ' ·"]');
}

async function scrollToLine(panel: Locator, text: string) {
  const line = panel.getByText(text, { exact: false }).first();
  await expect(line).toBeVisible();
  await line.evaluate(element => {
    const scroll = element.closest<HTMLElement>('[tabindex="0"]')!;
    scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 26;
  });
}

test('real historical comparison keeps read positions, all paths, and an overflow pin through refresh', async ({ page, request }, info) => {
  const cwd = await cleanCheckout(historical.head);
  try {
    const { checkoutId, dialog, architecture, overlay, shelf } = await openAtlas(page, request, cwd);
    await expect(overlay).toContainText('24 paths · 55 hunks');
    await expect(architecture.getByRole('button', { name: /Canvas & spatial/ })).toBeVisible();
    await expect(architecture.getByRole('button', { name: /Session storage/ })).toBeVisible();
    const all = group(overlay, 'All changed paths');
    expect(await all.locator('details').count()).toBe(24);
    await group(overlay, 'Unassigned & metadata').locator('summary').first().click();
    await expect(group(overlay, 'Unassigned & metadata').locator('summary').filter({ hasText: 'AGENTS.md' })).toBeVisible();
    await group(overlay, 'Unassigned & metadata').locator('summary').first().click();
    if (process.env.CODEAI_ATLAS_DEMO_BASE) await page.screenshot({ path: info.outputPath('historical-overview.png'), animations: 'disabled' });

    await architecture.getByRole('button', { name: /POST \/api\/agent\/run-now/ }).click();
    await expect(overlay).toContainText('Verified static local route at head');
    await expect(overlay).toContainText('attached machine routing is conditional');
    const mapped = group(overlay, 'Mapped here');
    await pinFrom(mapped, appShell, '−2646–2651 / +2646–2669');
    await expect(mapped.getByRole('button', { name: /3552/ })).toHaveCount(0);
    await pinFrom(mapped, runNow);
    const first = pinPanel(shelf, appShell);
    const second = pinPanel(shelf, runNow);
    await expect(first).toContainText("fetch(machineApiPath('/api/agent/run-now'");
    await expect(second).toContainText('await runRegistry.runNow(runId)');
    const firstScroll = first.locator('div[tabindex="0"]');
    const secondScroll = second.locator('div[tabindex="0"]');
    await firstScroll.evaluate(element => { element.scrollTop = 60; });
    await secondScroll.evaluate(element => { element.scrollTop = 48; });
    const top = async (element: Locator) => element.evaluate(node => node.scrollTop);
    const positions = [await top(firstScroll), await top(secondScroll)];
    expect(positions.every(position => position > 0)).toBe(true);
    const geometry = [await architecture.boundingBox(), await first.boundingBox(), await second.boundingBox()];

    await architecture.getByRole('button', { name: /Run now → registry/ }).click();
    await pinFrom(mapped, registry);
    await expect(pinPanel(shelf, registry)).toContainText('async runNow(runId: string)');
    await expect(shelf.locator(':scope > header').getByRole('status')).toHaveText('3 pinned');
    expect([await architecture.boundingBox(), await first.boundingBox(), await second.boundingBox()]).toEqual(geometry);
    expect([await top(firstScroll), await top(secondScroll)]).toEqual(positions);
    if (process.env.CODEAI_ATLAS_DEMO_BASE) {
      await scrollToLine(first, "fetch(machineApiPath('/api/agent/run-now'");
      await scrollToLine(second, 'await runRegistry.runNow(runId)');
      await scrollToLine(pinPanel(shelf, registry), 'async runNow(runId: string)');
      await page.screenshot({ path: info.outputPath('historical-three-patches.png'), animations: 'disabled' });
      await firstScroll.evaluate((element, position) => { element.scrollTop = position; }, positions[0]);
      await secondScroll.evaluate((element, position) => { element.scrollTop = position; }, positions[1]);
    }

    await architecture.getByRole('button', { name: /Run scheduler/ }).click();
    await pinFrom(mapped, scheduler);
    await expect(pinPanel(shelf, scheduler)).toContainText('toEqual({ ok: true, queued: true })');
    await expect(shelf.locator(':scope > header').getByRole('status')).toHaveText('4 pinned · 1 outside view');
    expect(await first.boundingBox()).toEqual(geometry[1]);
    expect(await top(firstScroll)).toBe(positions[0]);
    await shelf.getByRole('button', { name: 'Show next pins' }).click();
    const fourth = pinPanel(shelf, scheduler);
    await scrollToLine(fourth, 'toEqual({ ok: true, queued: true })');
    const fourthPosition = await top(fourth.locator('div[tabindex="0"]'));
    await expect(fourth).toBeInViewport({ ratio: 0.98 });
    if (process.env.CODEAI_ATLAS_DEMO_BASE) {
      await page.screenshot({ path: info.outputPath('historical-scheduler-assertion.png'), animations: 'disabled' });
    }
    await page.reload();
    await expect(dialog).toBeVisible();
    await expect(fourth).toContainText('toEqual({ ok: true, queued: true })');
    await expect(fourth).toBeInViewport({ ratio: 0.98 });
    expect(await top(fourth.locator('div[tabindex="0"]'))).toBe(fourthPosition);
    await shelf.getByRole('button', { name: 'Show previous pins' }).click();
    await expect(first).toBeInViewport({ ratio: 0.98 });
    expect([await top(firstScroll), await top(secondScroll)]).toEqual(positions);

    await dialog.getByRole('textbox', { name: 'Base ref' }).fill(historical.head);
    await dialog.getByRole('textbox', { name: 'Head ref' }).fill(historical.head);
    await dialog.getByRole('button', { name: 'Compare' }).click();
    await expect(overlay).toContainText('No committed changes in this comparison.');
    await expect(shelf.locator(':scope > header').getByRole('status')).toHaveText('0 pinned');
    expect(await git(cwd, 'status', '--porcelain')).toBe('');

    await dialog.getByRole('textbox', { name: 'Base ref' }).fill(historical.base);
    await dialog.getByRole('button', { name: 'Compare' }).click();
    await expect(overlay).toContainText('24 paths');
    await architecture.getByRole('button', { name: /POST \/api\/agent\/run-now/ }).click();
    for (const point of ['source', 'target', 'routing']) {
      await overlay.getByRole('button', { name: 'Pin ' + point + ' evidence' }).click();
    }
    await expect(pinPanel(shelf, appShell)).toContainText("fetch(machineApiPath('/api/agent/run-now'");
    await expect(pinPanel(shelf, runNow)).toContainText('runRegistry.runNow(runId)');
    await expect(pinPanel(shelf, 'src/features/machines/routes.ts')).toContainText('machineId === localMachineId');
    if (process.env.CODEAI_ATLAS_DEMO_BASE) {
      await page.screenshot({ path: info.outputPath('historical-edge-evidence.png'), animations: 'disabled' });
    }

    const rejected = await request.get('/api/repository/atlas?' + new URLSearchParams({ checkoutId, op: 'compare', base: '--help', head: 'HEAD' }));
    expect(rejected.status()).toBe(400);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('captures the actual topic delta and verified source at both ends of its HTTP edge', async ({ page, request }, info) => {
  const base = process.env.CODEAI_ATLAS_DEMO_BASE;
  test.skip(!base, 'Set CODEAI_ATLAS_DEMO_BASE to capture the committed topic delta.');
  const head = (await git(process.cwd(), 'rev-parse', 'HEAD')).trim();
  const cwd = await cleanCheckout(head);
  try {
    const { checkoutId, dialog, architecture, overlay, shelf } = await openAtlas(page, request, cwd, 'light');
    await dialog.getByRole('textbox', { name: 'Base ref' }).fill(base!);
    await dialog.getByRole('textbox', { name: 'Head ref' }).fill(head);
    await dialog.getByRole('button', { name: 'Compare' }).click();
    const paths = (await git(cwd, 'diff', '--name-only', '-z', base!, head)).split('\0').filter(Boolean);
    await expect(overlay).toContainText(paths.length + ' paths ·');
    const query = new URLSearchParams({ checkoutId, base: base!, head, op: 'compare' });
    const comparison = await (await request.get('/api/repository/atlas?' + query)).json() as AtlasComparison;
    expect(comparison.files.map(file => file.path)).toEqual(paths);
    expect(await git(cwd, 'status', '--porcelain')).toBe('');
    await page.screenshot({ path: info.outputPath('topic-overview.png'), animations: 'disabled' });

    const all = group(overlay, 'All changed paths');
    const ui = 'src/features/repository/atlas/ArchitectureAtlas.tsx';
    const api = 'src/app/api/repository/atlas/route.ts';
    const reader = 'src/server/repository/gitAtlas.ts';
    for (const file of [ui, api, reader]) await pinFrom(all, file);
    await expect(shelf.locator(':scope > header').getByRole('status')).toHaveText('3 pinned');
    await scrollToLine(pinPanel(shelf, ui), 'async function atlasRead');
    await scrollToLine(pinPanel(shelf, api), 'export async function GET');
    await scrollToLine(pinPanel(shelf, reader), 'export async function readAtlasComparison');
    await page.screenshot({ path: info.outputPath('topic-three-patches.png'), animations: 'disabled' });

    while (await shelf.getByRole('button', { name: /^Close pin/ }).count()) {
      await shelf.getByRole('button', { name: /^Close pin/ }).first().click();
    }
    await architecture.getByRole('button', { name: /GET \/api\/repository\/atlas/ }).click();
    await expect(overlay).toContainText('Verified static local route at head');
    for (const point of ['source', 'target', 'routing']) await overlay.getByRole('button', { name: 'Pin ' + point + ' evidence' }).click();
    await expect(pinPanel(shelf, ui)).toContainText('await fetch(endpoint');
    await expect(pinPanel(shelf, api)).toContainText('readAtlasComparison(checkout.realPath');
    await expect(pinPanel(shelf, 'src/features/machines/routes.ts')).toContainText('machineId === localMachineId');
    await page.screenshot({ path: info.outputPath('topic-edge-evidence.png'), animations: 'disabled' });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
