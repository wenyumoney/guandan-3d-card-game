import { localChromium } from './tests/localChromium'
import { defineConfig, devices } from '@playwright/test'

/** 生产构建验证配置：本机回环地址下使用与线上同一入口，覆盖静态资源和 WS 升级。 */
export default defineConfig({
  testDir: './tests',
  testMatch: '**/prod-verify.spec.ts',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5288',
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
    command: 'node --import tsx server/prod.ts',
    env: { GUANDAN_HOST: '127.0.0.1', PORT: '5288' },
    url: 'http://127.0.0.1:5288',
    reuseExistingServer: false,
    timeout: 15_000,
  },
})
