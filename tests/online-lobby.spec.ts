/**
 * 联机大厅 UX 测试：连接状态徽章、房间码大显示、座位选座标记、昵称持久化。
 *
 * 运行：npx playwright test tests/online-lobby.spec.ts
 */
import { test, expect } from '@playwright/test'

test('联机大厅：连接状态/房间码/选座/昵称持久化', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true)
  const helpClose = page.locator('.menu-help-close')
  if (await helpClose.isVisible().catch(() => false)) await helpClose.click()
  await page.locator('.menu-online').click()

  // 连接状态徽章存在，初始未连接
  const conn = page.locator('#lobby-conn')
  await expect(conn).toBeVisible()
  await expect(conn).toHaveText(/未连接/)

  // 昵称输入 → 持久化到 localStorage
  await page.locator('#player-name').fill('阿蛋')
  const saved = await page.evaluate(() => localStorage.getItem('guandan-nick'))
  expect(saved).toBe('阿蛋')

  // 创建房间 → 连接 → 徽章已连接 + 房间码 4 位
  await page.locator('#btn-create').click()
  await expect(conn).toHaveText(/已连接/, { timeout: 8000 })
  await expect(page.locator('#lobby-room')).toBeVisible()
  const code = (await page.locator('#room-code-display').textContent())?.trim() ?? ''
  expect(code).toMatch(/^\d{4}$/)
  // 房间码大显示 + 复制按钮
  await expect(page.locator('#btn-copy-code')).toBeVisible()

  // 四个座位
  await expect(page.locator('.seat-slot')).toHaveCount(4)

  // 选座 → 我的座位带「你」标记 + 高亮
  await page.locator('#seat-0').click()
  await expect(page.locator('#seat-0')).toHaveClass(/mine/)
  await expect(page.locator('#seat-0')).toContainText('你')

  // 玩家列表包含自己
  await expect(page.locator('#player-list')).toContainText('阿蛋')
  await expect(page.locator('#player-list .player-tag.mine')).toBeVisible()

  // 开始按钮可用（AI 补齐）
  await expect(page.locator('#btn-start')).toBeEnabled()
  await expect(page.locator('#btn-start')).toContainText('AI 补齐')
})
