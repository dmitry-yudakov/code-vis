import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

test.skip(process.platform !== 'linux' || !process.env.CODEAI_E2E_ELECTRON_PATH,
  'Set CODEAI_E2E_ELECTRON_PATH to the Forge-packaged Linux executable');

function launchDesktop(profile: string, args: string[] = []) {
  return _electron.launch({
    executablePath: process.env.CODEAI_E2E_ELECTRON_PATH!,
    args: ['--ozone-platform=x11', ...args],
    env: { ...process.env, XDG_CONFIG_HOME: profile },
    // The test runner may lack access to Linux user namespaces under Xvfb.
    chromiumSandbox: false,
  });
}

test('Electron recovers when a new or saved server address accepts a connection without responding', async ({ baseURL }) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'codeai-electron-stall-'));
  let requests = 0;
  const stalled = createServer(() => { requests++; });
  let app: ElectronApplication | undefined;
  try {
    await new Promise<void>(resolve => stalled.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(stalled.address() as AddressInfo).port}`;
    app = await launchDesktop(profile);
    let page = await app.firstWindow();
    const address = () => page.getByRole('textbox', { name: 'Server address' });
    const connect = () => page.getByRole('button', { name: 'Connect', exact: true });
    const error = () => page.getByRole('alert');

    await address().fill(origin);
    await connect().click({ noWaitAfter: true });
    await expect.poll(() => requests).toBeGreaterThan(0);
    await expect(error()).toContainText('Connection timed out', { timeout: 12_000 });
    await expect(address()).toHaveValue(origin);
    await expect(address()).toBeEditable();

    await app.close();
    const beforeRelaunch = requests;
    app = await launchDesktop(profile);
    page = await app.firstWindow();
    const currentURL = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL());
    await expect.poll(() => requests).toBeGreaterThan(beforeRelaunch);
    await expect.poll(currentURL).toContain('auto=1');

    const beforeReload = requests;
    await app.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu()!.items.find((item: { label: string }) => item.label === 'View');
      view.submenu.items[0].click();
    });
    await expect.poll(() => requests).toBeGreaterThan(beforeReload);
    await expect.poll(currentURL, { timeout: 12_000 }).toContain('Connection+timed+out');
    await expect(address()).toHaveValue(origin);
    await expect(error()).toContainText('Connection timed out');

    const beforeRetry = requests;
    await address().focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => requests).toBeGreaterThan(beforeRetry);
    // Use the form's keyboard path during provisional navigation, when locator actions can wait
    // for a new renderer context even though the current document still receives input.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect.poll(currentURL).not.toContain('error=');
    await expect(error()).toBeHidden();
    await address().fill(baseURL!);
    await connect().click();
    await expect(page.locator('.app-header').getByRole('heading', { name: 'Arena' })).toBeVisible();
  } finally {
    await app?.close();
    if (stalled.listening) {
      await new Promise<void>(resolve => {
        stalled.close(() => resolve());
        stalled.closeAllConnections();
      });
    }
    await rm(profile, { recursive: true, force: true });
  }
});

test('Electron opens CodeAI with native controls and retains the connection across launches', async ({ baseURL }, testInfo) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'codeai-electron-test-'));
  const redirect = createServer((_request, response) => {
    response.writeHead(302, { Location: baseURL! }).end();
  });
  let app: ElectronApplication | undefined;
  const launch = () => launchDesktop(profile, ['--use-fake-device-for-media-stream']);
  try {
    await new Promise<void>(resolve => redirect.listen(0, '127.0.0.1', resolve));
    const otherOrigin = `http://127.0.0.1:${(redirect.address() as AddressInfo).port}`;
    app = await launch();
    const page = await app.firstWindow();
    const address = page.getByRole('textbox', { name: 'Server address' });
    const connect = page.getByRole('button', { name: 'Connect', exact: true });
    await expect(address).toHaveValue('http://localhost:3023');

    await address.fill('http://192.168.0.2');
    await connect.click();
    await expect(page.getByRole('alert')).toContainText('Enter an HTTPS server address');

    await address.fill(otherOrigin);
    await connect.click();
    await expect(page.getByRole('alert')).toContainText('redirected to a different address');
    await expect(address).toHaveValue(otherOrigin);
    await new Promise<void>(resolve => redirect.close(() => resolve()));
    await connect.click();
    await expect(page.getByRole('alert')).toContainText('Could not reach CodeAI');
    await expect(address).toHaveValue(otherOrigin);

    await address.fill(baseURL!);
    await connect.click();
    const header = page.locator('.app-header');
    await expect(header.getByRole('heading', { name: 'Arena' })).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-wide-titlebar', '');
    const overlay = await page.evaluate(() => {
      const { x, y, width, height } = (navigator as Navigator & {
        windowControlsOverlay: { getTitlebarAreaRect(): DOMRect };
      }).windowControlsOverlay.getTitlebarAreaRect();
      return { x, y, width, height };
    });
    expect(overlay.height).toBeGreaterThan(0);
    expect(overlay.x + overlay.width).toBeLessThan(await page.evaluate(() => innerWidth));
    const brand = header.getByRole('link', { name: 'CodeAI Arena' });
    expect((await brand.boundingBox())!.y).toBeLessThan(overlay.height);
    expect(await brand.evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
    expect(await page.evaluate(() => ['require', 'connection'].map(key => typeof Reflect.get(window, key))))
      .toEqual(['undefined', 'undefined']);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
    expect(await page.evaluate(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      return stream.getAudioTracks().length;
    })).toBe(1);
    expect(await page.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true })
      .then(() => 'allowed', (error: DOMException) => error.name))).toBe('NotAllowedError');
    await app.evaluate(({ shell, app }) => {
      shell.openExternal = async (url: string) => { app.emit('test-external-link', url); };
    });
    const openedLink = app.evaluate(({ app }) => new Promise<string>(resolve => app.once('test-external-link', resolve)));
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.href = 'mailto:team@example.com';
      link.target = '_blank';
      link.textContent = 'Contact test';
      link.style.cssText = 'position: fixed; top: 64px; left: 100px; z-index: 100;';
      document.body.append(link);
    });
    await page.getByRole('link', { name: 'Contact test' }).click();
    expect(await openedLink).toBe('mailto:team@example.com');
    await page.getByRole('link', { name: 'Contact test' }).evaluate(link => link.remove());
    await page.screenshot({ path: testInfo.outputPath('wide.png') });

    const window = await app.browserWindow(page);
    await window.evaluate(win => win.setSize(640, 640));
    await expect(page.locator('body')).not.toHaveAttribute('data-wide-titlebar');
    await expect.poll(async () => (await header.getByRole('heading', { name: 'Arena' }).boundingBox())?.y ?? 0)
      .toBeGreaterThanOrEqual(overlay.height);
    await page.screenshot({ path: testInfo.outputPath('narrow.png') });

    await page.evaluate(() => localStorage.setItem('code-ai:theme', 'dark'));
    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await expect(reopened.locator('.app-header').getByRole('heading', { name: 'Arena' })).toBeVisible();
    await expect(reopened.locator('html')).toHaveAttribute('data-appearance', 'dark');
    await reopened.screenshot({ path: testInfo.outputPath('dark.png') });

    await app.evaluate(({ Menu }) => {
      const connection = Menu.getApplicationMenu()!.items.find((item: { label: string }) => item.label === 'Connection');
      connection.submenu.items[0].click();
    });
    await expect(reopened.getByRole('textbox', { name: 'Server address' })).toHaveValue(baseURL!);
  } finally {
    if (redirect.listening) await new Promise<void>(resolve => redirect.close(() => resolve()));
    await app?.close();
    await rm(profile, { recursive: true, force: true });
  }
});
