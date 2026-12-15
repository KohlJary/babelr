// SPDX-License-Identifier: MIT
/**
 * A second device doesn't take over the account's DM key, and a backup
 * brings the key across (crypto/backup.ts, crypto/setup.ts, E2EKeyBanner).
 *
 * Each browser context is a device: its own IndexedDB, so its own keypair.
 * Point it at any running tower with BABELR_E2E_URL (the playwright config's
 * dev client otherwise).
 */
import { test, expect, type Page, type BrowserContext } from '@playwright/test';

const PASSWORD = 'test-password-12chars';
const PASSPHRASE = 'two devices, one key';

async function onServer(page: Page): Promise<JsonWebKey | null> {
  const me = await (await page.request.get('/auth/me')).json();
  const res = await page.request.get(`/users/${me.id}/publickey`);
  return (await res.json()).publicKey;
}

async function deviceKey(page: Page): Promise<JsonWebKey | null> {
  return page.evaluate(
    () =>
      new Promise<JsonWebKey | null>((resolve) => {
        const req = indexedDB.open('babelr-keys', 1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('keypairs')) return resolve(null);
          const get = db.transaction('keypairs').objectStore('keypairs').get('default');
          get.onsuccess = async () =>
            resolve(get.result ? await crypto.subtle.exportKey('jwk', get.result.publicKey) : null);
        };
        req.onerror = () => resolve(null);
      }),
  );
}

/** The front door: a page before sign-in, with a "Come in" button. */
async function toAuthForm(page: Page) {
  await page.goto('/');
  const comeIn = page.getByRole('button', { name: 'Come in' });
  await expect(comeIn.or(page.locator('.auth-form'))).toBeVisible({ timeout: 10000 });
  if (await comeIn.isVisible()) await comeIn.click();
  await page.locator('.auth-form').waitFor({ timeout: 10000 });
}

/** Through onboarding, whatever its steps are now: a name, then Next/Skip to the end. */
async function throughOnboarding(page: Page) {
  await page.locator('.onboarding-step input[type="text"]').first().fill('Two Devices');
  for (let i = 0; i < 10 && !(await page.locator('.app-layout').isVisible()); i++) {
    const next = page.locator('.onboarding-btn.primary, .onboarding-skip').last();
    if (await next.isVisible().catch(() => false)) await next.click();
    await page.waitForTimeout(300);
  }
  await page.locator('.app-layout').waitFor({ timeout: 10000 });
}

async function signIn(context: BrowserContext, email: string): Promise<Page> {
  const page = await context.newPage();
  await toAuthForm(page);
  await page.getByPlaceholder('Email').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.locator('button.auth-submit').click();
  await page.locator('.app-layout').waitFor({ timeout: 15000 });
  return page;
}

test('a second device asks instead of replacing the DM key, and a backup brings it across', async ({
  browser,
}) => {
  test.setTimeout(90_000); // PBKDF2 at its real cost runs twice
  const name = `e2ekey_${Date.now()}`;
  const email = `${name}@test.babelr.local`;

  // Device one: register; the first device makes the key.
  const one = await browser.newContext();
  const p1 = await one.newPage();
  await toAuthForm(p1);
  await p1
    .locator('.auth-tab')
    .filter({ hasText: /register/i })
    .click();
  await p1.getByPlaceholder('Username').fill(name);
  await p1.getByPlaceholder('Email').fill(email);
  await p1.getByPlaceholder('Password').fill(PASSWORD);
  await p1.locator('button.auth-submit').click();
  await p1.locator('.onboarding-card').waitFor({ timeout: 15000 });
  await throughOnboarding(p1);
  await expect.poll(() => deviceKey(p1), { timeout: 10000 }).not.toBeNull();
  const original = await deviceKey(p1);
  await expect.poll(() => onServer(p1)).toMatchObject({ x: original!.x, y: original!.y });

  // Device two: no key here, so it says so and leaves the account's key alone.
  const two = await browser.newContext();
  const p2 = await signIn(two, email);
  await expect(p2.getByText('Your DM key is on another device')).toBeVisible({ timeout: 10000 });
  expect(await deviceKey(p2)).toBeNull();
  expect(await onServer(p2)).toMatchObject({ x: original!.x, y: original!.y });

  // Device one: Settings › Messages › DM key › Make a backup.
  // From the House page, Settings is reached through All tools (no channel header there).
  await p1.getByText('All tools').click();
  await p1.locator('.tools-link').click();
  await p1.locator('.tabbed-view-tab').filter({ hasText: 'Messages' }).click();
  await p1.getByPlaceholder('Passphrase').fill(PASSPHRASE);
  await p1.getByRole('button', { name: 'Make a backup' }).click();
  const line = await p1.locator('textarea[readonly]').inputValue({ timeout: 30000 });
  expect(line).toMatch(/^babelr-dm-key-v1:/);

  // Device two: bring it here.
  await p2.getByRole('button', { name: 'Bring my key here' }).click();
  await p2.getByPlaceholder('Paste the backup line').fill(line);
  await p2.getByPlaceholder('Passphrase').fill(PASSPHRASE);
  await p2.getByRole('button', { name: 'Restore' }).click();
  await expect(p2.getByText('Your DM key is on another device')).toBeHidden({ timeout: 30000 });
  expect(await deviceKey(p2)).toMatchObject({ x: original!.x, y: original!.y });
  expect(await onServer(p2)).toMatchObject({ x: original!.x, y: original!.y });

  await one.close();
  await two.close();
});
