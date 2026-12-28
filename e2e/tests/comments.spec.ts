import type { Page } from '@playwright/test';

import { EDITOR_EMAIL, asPerson, expect, signIn, test } from '../fixtures';

const TITLE = 'Untitled document';
const editor = (page: Page) => page.getByRole('textbox', { name: TITLE });
const comment = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text });

/** A new document with one sentence, shared with somebody who may only comment. */
async function shareForComments(page: Page): Promise<string> {
  await signIn(page);
  await page.getByRole('button', { name: 'New document' }).click();
  await expect(page.getByText('Synced', { exact: true })).toBeVisible({ timeout: 20_000 });
  await editor(page).click();
  await page.keyboard.type('Tomatoes');
  await page.getByRole('button', { name: 'Share' }).click();
  const share = page.getByRole('dialog');
  await share.getByLabel('Email').fill(EDITOR_EMAIL);
  await share.getByRole('combobox').first().selectOption('COMMENTER');
  await share.getByRole('button', { name: /invite/iu }).click();
  await expect(share.locator('.share-person')).toHaveCount(2);
  await page.keyboard.press('Escape');
  return page.url();
}

test('somebody who may only comment comments on the words they chose, and the owner answers by closing it', async ({
  page,
  browser,
}) => {
  const url = await shareForComments(page);
  await page.getByRole('button', { name: 'Comments' }).click();
  await expect(page.getByText('No open comments.')).toBeVisible();

  const reader = await asPerson(browser, EDITOR_EMAIL);
  await reader.goto(url);
  await expect(reader.getByText('Commenting only.', { exact: false })).toBeVisible();
  await expect(editor(reader)).toHaveAttribute('contenteditable', 'false');
  await editor(reader).getByText('Tomatoes').dblclick();
  await reader.getByRole('button', { name: 'Comments' }).click();
  await expect(reader.locator('.comment-form .comment-quote')).toHaveText('Tomatoes');
  await reader.getByLabel('New comment').fill('Which kind?');
  await reader.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(comment(reader, 'Which kind?').locator('.comment-quote')).toHaveText('Tomatoes');
  await expect(reader.getByLabel('New comment')).toHaveValue('');

  // The owner's panel was open the whole time and nobody reloaded it.
  await expect(comment(page, 'Which kind?')).toBeVisible({ timeout: 20_000 });
  await comment(page, 'Which kind?').getByRole('button', { name: 'Resolve' }).click();
  await expect(page.getByText('Resolved (1)')).toBeVisible();
  await expect(reader.getByText('Resolved (1)')).toBeVisible({ timeout: 20_000 });

  // Not their comment, so there is nothing to press on it.
  await page.getByLabel('New comment').fill('From the owner');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(comment(reader, 'From the owner')).toBeVisible({ timeout: 20_000 });
  await expect(comment(reader, 'From the owner').getByRole('button')).toHaveCount(0);
  await reader.context().close();
});

test('a comment is deleted only after a yes, and Escape does not throw a draft away', async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole('button', { name: 'New document' }).click();
  await page.getByRole('button', { name: 'Comments' }).click();
  await page.getByLabel('New comment').fill('Not needed');
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('New comment')).toHaveValue('Not needed');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();

  page.once('dialog', (dialog) => void dialog.dismiss());
  await comment(page, 'Not needed').getByRole('button', { name: 'Delete' }).click();
  await expect(comment(page, 'Not needed')).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await comment(page, 'Not needed').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No open comments.')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByLabel('New comment')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Comments' })).toBeFocused();
});
