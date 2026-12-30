/**
 * 联机 AI 形象集成测试：单人建房开局（AI 补齐空位）→ 服务端 game_start 的
 * seatPlayers 对 AI 座给 {playerId:''} → 客户端应识别并显示机关兽形象。
 *
 * 运行：npx playwright test tests/online-avatar.spec.ts
 */
import { test, expect } from '@playwright/test'

test('联机建房单人开局：AI 座位显示机关兽形象', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true)

  // 关玩法说明 → 进入联机
  const helpClose = page.locator('.menu-help-close')
  if (await helpClose.isVisible().catch(() => false)) await helpClose.click()
  await page.locator('.menu-online').click()

  // 创建房间 + 昵称 + 选座 0
  await page.locator('#player-name').fill('QA')
  await page.locator('#btn-create').click()
  await page.locator('#seat-0').click()

  // 开局（AI 补齐 3 个空位）
  const startBtn = page.locator('#btn-start')
  await expect(startBtn).toBeEnabled({ timeout: 8000 })
  await startBtn.click()

  // 等 game_start → 机关兽形象加载并显示（AI 空座被识别）
  await page.waitForFunction(
    () => {
      const d = (window as any).__THREE_GAME_DIAGNOSTICS__?.()
      return d?.avatars?.loaded === true && d?.avatars?.visible === true
    },
    undefined,
    { timeout: 15_000 },
  )
  const a = await page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__().avatars)
  expect(a.loaded).toBe(true)
  expect(a.visible).toBe(true)
  const visible = await page.evaluate(() =>
    (window as any).__THREE_GAME_DIAGNOSTICS__().layout.avatars.filter((box: {valid:boolean}|null) => box?.valid).length)
  expect(visible).toBe(3)
  await expect(page.locator('#hud .seat .role')).toHaveText(['', 'AI', 'AI', 'AI'])
})
