import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  retries: 0,
  use: { baseURL: 'http://127.0.0.1:4173' },
  webServer: { command: 'node server.js', url: 'http://127.0.0.1:4173/api/cart', reuseExistingServer: false, timeout: 20000 },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
