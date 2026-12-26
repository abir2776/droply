import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL: 'http://127.0.0.1:3200',
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.CHROME_PATH || '/opt/google/chrome/chrome', args: ['--no-sandbox'] },
  },
  webServer: {
    command: 'node server.mjs',
    url: 'http://127.0.0.1:3200/api/health',
    env: { PORT: '3200', HOSTNAME: '127.0.0.1', APP_ORIGIN: 'http://127.0.0.1:3200' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
