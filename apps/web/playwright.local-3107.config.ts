import { defineConfig, devices } from '@playwright/test';

try {
  process.loadEnvFile('.env.local');
} catch {
  // CI writes .env.local via `pnpm env:local`; absent locally until then.
}

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 20_000 },
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL: 'http://localhost:3107', trace: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm build && pnpm start -p 3107',
    url: 'http://localhost:3107/',
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
