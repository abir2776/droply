import { defineConfig } from '@playwright/test';

const port = process.env.SCAPRIN_TEST_PORT || '3200';
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL,
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.CHROME_PATH || '/opt/google/chrome/chrome', args: ['--no-sandbox'] },
  },
  webServer: {
    command: 'node server.mjs',
    url: `${baseURL}/api/health`,
    env: { PORT: port, HOSTNAME: '127.0.0.1', APP_ORIGIN: baseURL },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
