import { defineConfig } from '@playwright/test';
const frontendOnly = process.env.PLAYWRIGHT_FRONTEND_ONLY === '1';
const port = Number(process.env.PLAYWRIGHT_BASE_PORT ?? 5173);
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    browserName: 'chromium',
    ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: frontendOnly
      ? `npm run dev --workspace=frontend -- --port ${port} --strictPort`
      : 'npm run dev',
    url: baseURL,
    reuseExistingServer: !frontendOnly && !process.env.CI,
    timeout: 60000,
  },
});
