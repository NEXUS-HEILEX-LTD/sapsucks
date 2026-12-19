import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests drive a running production build: start the stack first (see docs/PRODUCTION.md),
 * then run `pnpm test:browser`. E2E_BASE_URL points them at another address. While sign-up is by
 * invitation, the tests need invite codes (see e2e/invite.ts).
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.E2E_BASE_URL ?? 'https://localhost',
    // On localhost the proxy serves a certificate it signed itself.
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
