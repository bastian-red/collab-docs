/**
 * The web app while the API is down. The suite's API stays up, so this starts a second web
 * server whose API address leads nowhere.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

import { expect, signIn, test } from '../fixtures';

const PORT = '3009';
const BASE = `http://localhost:${PORT}`;
const WEB = join(__dirname, '../../apps/web');

let server: ChildProcess;

test.beforeAll(async () => {
  server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', PORT], {
    cwd: WEB,
    env: { ...process.env, API_BASE_URL: 'http://127.0.0.1:1', APP_BASE_URL: BASE, AUTH_URL: BASE },
    stdio: 'ignore',
  });
  await expect(async () => expect((await fetch(`${BASE}/sign-in`)).ok).toBe(true)).toPass();
});

test.afterAll(async () => {
  server.kill();
  await once(server, 'exit');
});

test('a sign-in that could not be checked does not blame the password', async ({ page }) => {
  await page.goto(`${BASE}/sign-in`);
  await page.getByLabel('Email').fill('someone@example.test');
  await page.getByLabel('Password').fill('the-right-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.form-error')).toHaveText(
    'We could not check your password just now. Try again in a moment.',
  );
});

test('the library says the service is down and offers another try', async ({ page }) => {
  // Cookies do not depend on the port, so this session is good on both servers.
  await signIn(page);
  await page.goto(`${BASE}/`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page could not be loaded');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});
