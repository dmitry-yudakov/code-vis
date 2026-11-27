import { expect, test } from '@playwright/test';

for (const { width, colorScheme, reducedMotion } of [
  { width: 1440, colorScheme: 'light', reducedMotion: 'no-preference' },
  { width: 390, colorScheme: 'dark', reducedMotion: 'reduce' },
] as const) {
  test(`startup waits for device access and Arena data at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme, reducedMotion });
    let releaseAccess!: () => void;
    let releaseArena!: () => void;
    const access = new Promise<void>(resolve => { releaseAccess = resolve; });
    const firstSnapshot = new Promise<void>(resolve => { releaseArena = resolve; });
    await page.route('**/api/auth/status', async route => { await access; await route.fallback(); });
    await page.route('**/api/arena', async route => { await firstSnapshot; await route.fallback(); });

    const opening = page.getByRole('status').filter({ hasText: 'Opening workspace…' });
    const dots = opening.locator('.workspace-loading-dots > span');
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await expect(opening).toBeVisible();
      await expect(dots).toHaveCount(3);
      await expect(dots.first()).toHaveCSS('animation-name', reducedMotion === 'reduce' ? 'none' : 'workspace-loading-pulse');
      await page.screenshot({ path: testInfo.outputPath('device-check.png') });

      releaseAccess();
      await expect(page).toHaveURL(/\/arena$/);
      await expect(page.getByRole('heading', { name: 'Arena', exact: true })).toBeVisible();
      const loadingPane = page.locator('.app-loading');
      await expect(loadingPane.getByRole('status')).toHaveText('Opening workspace…');
      const bounds = await loadingPane.boundingBox();
      expect(bounds!.x + bounds!.width).toBeCloseTo(width);
      await expect(page.getByRole('tab', { name: /^Active/ })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('arena-check.png') });

      releaseArena();
      await expect(page.getByRole('tab', { name: /^Active/ })).toBeVisible();
      await expect(opening).toHaveCount(0);
    } finally {
      releaseAccess();
      releaseArena();
    }
  });
}

for (const { endpoint, message } of [
  { endpoint: '/api/auth/status', message: 'Start request failed.' },
  { endpoint: '/api/projects', message: 'Start request failed.' },
  { endpoint: '/api/arena', message: 'Could not subscribe to workspace updates.' },
]) {
  test(`startup recovers when ${endpoint} fails`, async ({ page }) => {
    let unavailable = true;
    let retryRequested = false;
    await page.route(`**${endpoint}`, route => {
      const reconnecting = endpoint === '/api/arena' && route.request().headers().accept?.includes('application/x-ndjson');
      if (retryRequested && !reconnecting) unavailable = false;
      return unavailable
        ? route.fulfill({ status: 503, json: { error: 'Start request failed.' } })
        : route.fallback();
    });

    await page.goto('/');
    await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
    await expect(page.getByText('Opening workspace…', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /^Active/ })).toHaveCount(0);
    retryRequested = true;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('tab', { name: /^Active/ })).toBeVisible();
    await expect(page.getByText(message, { exact: true })).toHaveCount(0);
  });
}
