import { localChromium } from './tests/localChromium'
import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  // prod-verify 断言生产构建（无调试钩子），必须用 npm run test:prod（playwright.prod.config.ts → 生产入口）
  testIgnore: ['**/prod-verify.spec.ts'],
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1, // 多个 WebGL 页面共用 GPU，串行测量帧间隔。
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    headless: true,
    viewport: { width: 1280, height: 720 },
    actionTimeout: 10_000,
    trace: 'off',
    launchOptions: {
      executablePath: localChromium,
    },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 30_000,
  },
})
