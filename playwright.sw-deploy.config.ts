// SPDX-License-Identifier: MIT
// Service-worker deploy tests (e2e/sw-deploy.spec.ts): production builds on their own static
// server, so no dev server here.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'sw-deploy.spec.ts',
  timeout: 90_000,
  retries: 0,
  workers: 1,
  use: { headless: true },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'chromium-mobile', use: { ...devices['Pixel 7'] } },
    // WebKit (devices['iPhone 14']) belongs here too; it needs system libraries this host lacks.
  ],
});
