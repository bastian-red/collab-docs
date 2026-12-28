import type { Page } from '@playwright/test';

import { expect, signIn, test } from '../fixtures';

const unique = (label: string) =>
  `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

const rail = (page: Page) => page.getByRole('navigation', { name: 'Library' });

async function makeFolder(page: Page, name: string) {
  await page.getByRole('button', { name: 'New folder' }).click();
  await page.getByLabel('Folder name').fill(name);
  await page.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

test('a folder is made, renamed, filled and deleted, and the document outlives it', async ({
  page,
}) => {
  await signIn(page);
  const first = unique('Plans');
  const name = unique('Roadmap');
  await makeFolder(page, first);

  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('New name').fill(name);
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(rail(page).getByRole('link', { name })).toBeVisible();
  await expect(rail(page).getByRole('link', { name: first })).toHaveCount(0);

  // A document that starts elsewhere is filed from its own page.
  await page.goto('/?folder=root');
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByRole('button', { name: /^Rename/u }).click();
  const title = unique('Filed');
  await page.getByLabel('Document title').fill(title);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await page.getByRole('combobox', { name: /^Folder/u }).selectOption({ label: name });
  await page.getByRole('button', { name: 'Move document' }).click();
  await expect(page.getByText(`It is in ${name} now.`)).toBeVisible();

  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name }).click();
  await expect(page.getByRole('link', { name: title })).toBeVisible();

  // No is no.
  page.once('dialog', (dialog) => void dialog.dismiss());
  await page.getByRole('button', { name: 'Delete folder' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();

  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('The documents are kept');
    void dialog.accept();
  });
  await page.getByRole('button', { name: 'Delete folder' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Not in a folder' })).toBeVisible();
  await expect(page.getByRole('link', { name: title })).toBeVisible();
  await expect(rail(page).getByRole('link', { name })).toHaveCount(0);
});

test('a folder goes inside another and back out, and a taken name is refused in words', async ({
  page,
}) => {
  await signIn(page);
  const outer = unique('Outer');
  const inner = unique('Inner');
  await makeFolder(page, outer);
  await page.goto('/');
  await makeFolder(page, inner);

  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await page.getByLabel('Move to').selectOption({ label: `Inside ${outer}` });
  await page.getByRole('button', { name: 'Move folder' }).click();
  await expect(rail(page).locator('.rail-nested').getByRole('link', { name: inner })).toBeVisible();

  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await page.getByLabel('Move to').selectOption({ label: 'The top' });
  await page.getByRole('button', { name: 'Move folder' }).click();
  await expect(rail(page).locator('.rail-nested').getByRole('link', { name: inner })).toHaveCount(
    0,
  );

  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('New name').fill(outer);
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'already a folder' })).toBeVisible();
  // What was typed is still there to be corrected.
  await expect(page.getByLabel('New name')).toHaveValue(outer);
});
