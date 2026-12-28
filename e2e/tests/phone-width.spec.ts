import type { Page } from '@playwright/test';

import { expect, openDemoDocument, signIn, test } from '../fixtures';

/**
 * No page may be wider than a phone. Wide content scrolls inside its own box.
 *
 * That box has to be `position: relative`: screen-reader-only text is absolutely
 * positioned, and without a positioned ancestor it escapes the box and widens the
 * whole page, although nothing visible is out of place.
 */
test.use({ viewport: { width: 390, height: 844 } });

async function expectNoSidewaysScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, `${page.url()} is wider than the screen`).toBeLessThanOrEqual(390);
}

test('the library, the trash, a document and the status page fit a phone', async ({ page }) => {
  await signIn(page);
  await expectNoSidewaysScroll(page);

  await openDemoDocument(page);
  await expect(page.getByRole('toolbar').first()).toBeVisible();
  await expectNoSidewaysScroll(page);

  for (const path of ['/?view=trash', '/status']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoSidewaysScroll(page);
  }
});

test('the forms for folders and the comments fit a phone', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'New folder' }).click();
  await expect(page.getByLabel('Folder name')).toBeVisible();
  await expectNoSidewaysScroll(page);

  await page.getByRole('link', { name: /^Drafts/u }).click();
  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(page.getByLabel('Move to')).toBeVisible();
  await expectNoSidewaysScroll(page);

  await openDemoDocument(page);
  await page.getByRole('button', { name: 'Comments' }).click();
  await expect(page.getByLabel('New comment')).toBeVisible();
  await expectNoSidewaysScroll(page);
});
