import type { Page } from '@playwright/test';

/** Start the visible setup in the foreground, including compact Arena setup. */
export async function startWithMessage(page: Page, text: string) {
  const setup = page.locator('.session-setup-dialog:visible');
  await setup.getByRole('textbox', { name: 'First message', exact: true }).fill(text);
  if (await setup.getByRole('button', { name: 'Start in background', exact: true }).isVisible()) {
    await setup.getByRole('button', { name: 'Expand setup', exact: true }).click();
  }
  await setup.getByRole('button', { name: 'Start session', exact: true }).click();
}
