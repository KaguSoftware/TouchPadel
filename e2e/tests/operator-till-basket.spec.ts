/**
 * The café till's order view on small screens and with lines not sent yet:
 *
 *  (a) F6 asks before it opens a new tab over unsent lines, and Cancel keeps them;
 *  (b) every action button holds its own label at 1024, 1280 and 1366 wide, in
 *      English and Arabic (a label used to run over the next button).
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import { OPERATOR_URL as CONFIG_OPERATOR_URL } from '../playwright.config';
import { DEV_PASSWORD, SEED_STAFF, appRpc, ensureOpenDay, serviceClient, signedInClient, voidOpenTabsByLabel } from './helpers';

const OPERATOR_URL = process.env.E2E_OPERATOR_URL ?? CONFIG_OPERATOR_URL;
const LABEL = 'Playwright basket';
/** Karak Tea, Regular (packages/db/fixtures/menu.sql). */
const KARAK_REGULAR = 'f1f70000-0000-4000-8000-0000f0050001';

async function openTill(browser: Browser, locale: 'en' | 'ar', tabId: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.addInitScript((l) => localStorage.setItem('touch-operator-locale', l), locale);
  const page = await context.newPage();
  await page.goto(`${OPERATOR_URL}/`);
  await page.locator('input[type="email"]').fill(SEED_STAFF.manager);
  await page.locator('input[type="password"]').fill(DEV_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('input[type="password"]')).toHaveCount(0, { timeout: 30_000 });
  await page.goto(`${OPERATOR_URL}/till?tab=${tabId}`);
  await expect(page.getByTestId('tab-actions')).toBeVisible({ timeout: 30_000 });
  return page;
}

test.describe('the till’s order view', () => {
  test.describe.configure({ mode: 'serial' });
  let tabId = '';

  test.beforeAll(async () => {
    const svc = serviceClient();
    await ensureOpenDay(svc);
    await voidOpenTabsByLabel(svc, LABEL);
    const manager = await signedInClient(SEED_STAFF.manager);
    try {
      const key = (type: string) => `DEV1:${type}:${crypto.randomUUID().replaceAll('-', '').toUpperCase().slice(0, 26)}`;
      const opened = await appRpc<{ tab_id: string }>(manager, 'open_tab', { p_label: LABEL, p_device_id: 'DEV1', p_idempotency_key: key('tab.open') });
      tabId = opened.tab_id;
      await appRpc(manager, 'till_add_items', {
        p_tab_id: tabId,
        p_items: [{ variant_id: KARAK_REGULAR, qty: 1 }],
        p_device_id: 'DEV1',
        p_idempotency_key: key('order.add_items'),
      });
    } finally {
      await manager.auth.signOut();
    }
  });

  test.afterAll(async () => {
    await voidOpenTabsByLabel(serviceClient(), LABEL);
  });

  test('(a) F6 asks before it drops lines not sent yet', async ({ browser }) => {
    const page = await openTill(browser, 'en', tabId);
    const sheet = page.getByRole('dialog');

    // Nothing waiting: straight to the new-tab window.
    await page.keyboard.press('F6');
    await expect(sheet).toContainText('New order');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    await page.getByRole('button', { name: /Karak Tea/ }).first().click();
    await sheet.getByRole('button', { name: /^Add/ }).click();
    await expect(sheet).toHaveCount(0);

    await page.keyboard.press('F6');
    await expect(sheet).toContainText('Discard unsent items?');
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toHaveCount(0);

    // Still there: asked again, and only then the new-tab window.
    await page.keyboard.press('F6');
    await expect(sheet).toContainText('The basket has 1 unsent line(s)');
    await sheet.getByRole('button', { name: 'Confirm' }).click();
    await expect(sheet).toContainText('New order');
    await page.context().close();
  });

  for (const locale of ['en', 'ar'] as const) {
    test(`(b) every action button holds its label (${locale})`, async ({ browser }) => {
      const page = await openTill(browser, locale, tabId);
      for (const width of [1024, 1280, 1366]) {
        await page.setViewportSize({ width, height: 768 });
        const spilled = () =>
          page.getByTestId('tab-actions').evaluate((grid) =>
            [...grid.querySelectorAll('button')]
              .filter((button) => {
                const box = button.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(button);
                const label = range.getBoundingClientRect();
                return label.left < box.left - 1 || label.right > box.right + 1 || label.top < box.top - 1 || label.bottom > box.bottom + 1;
              })
              .map((button) => button.textContent),
          );
        await expect.poll(spilled, { message: `${width} wide` }).toEqual([]);
      }
      await page.context().close();
    });
  }
});
