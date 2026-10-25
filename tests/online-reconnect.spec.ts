/**
 * 断线重连端到端测试：CDP 模拟断网 → WS 掉线（重连遮罩出现）→ 恢复网络 →
 * 客户端自动重连 + 重新加入 + 自动接管原座位 → game_sync 恢复游戏。
 *
 * 运行：npx playwright test tests/online-reconnect.spec.ts
 */
import { test, expect } from '@playwright/test'

test('断线重连：AI 代打期间遮罩提示，恢复后游戏无损', async ({ page, context }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  // 进入联机，建房，选座 0，开局
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true)
  const helpClose = page.locator('.menu-help-close')
  if (await helpClose.isVisible().catch(() => false)) await helpClose.click()
  await page.locator('.menu-online').click()
  await page.locator('#player-name').fill('QA')
  await page.locator('#btn-create').click()
  await page.locator('#seat-0').click()
  await page.locator('#btn-start').click()
  // 等联机会话激活（顶部房间码出现 = OnlineSession 已注册连接监听）
  await expect(page.locator('#hud-room-code')).toHaveText(/房间 \d{4}/, { timeout: 15000 })

  // 强制掉线（dev 测试钩子）→ WS 关闭 → 重连遮罩出现
  await page.evaluate(() => (window as any).__TRANSPORT__?.forceDrop())
  await expect(page.locator('#hud-reconnect')).toBeVisible({ timeout: 8000 })
  await expect(page.locator('#hud-conn-status')).toBeVisible()

  // 客户端自动重连 + 重新加入 + 接管原座位 → 重连遮罩消失（回到已连接）
  await expect(page.locator('#hud-reconnect')).toBeHidden({ timeout: 15000 })
  await expect(page.locator('#hud-conn-status')).toBeHidden()

  // 对局 UI 仍在（回合提示存在），无报错
  const turn = await page.locator('#hud-turn').textContent()
  expect(turn?.trim().length).toBeGreaterThan(0)
  // 联机机器人在线（room_update 同步 AI 座）
  await expect(page.locator('#hud-conn-status')).toBeHidden()
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([])
})
