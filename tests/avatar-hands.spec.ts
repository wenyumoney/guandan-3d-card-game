/**
 * AI 机器人手臂矫正回归：RobotExpressive 绑定姿势两手在身体中轴（掌心朝后、Idle 不动手臂）
 * → 表现为"牌桌中间反向手"。修复后手臂垂到身体左右两侧下方。
 * 断言：6 只手（3 台×2）、每只 y < 腰高（垂在身侧）、不在桌心。
 *
 * 运行：npx playwright test tests/avatar-hands.spec.ts
 */
import { test, expect } from '@playwright/test'

test('机器人手在身体两侧下方（不在中轴/桌心）', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true)
  await page.waitForTimeout(500)
  const hc = page.locator('.menu-help-close')
  for (let i = 0; i < 3; i++) { if (await hc.isVisible().catch(() => false)) { await hc.click(); await page.waitForTimeout(300) } }
  await page.locator('.menu-start').click({ timeout: 15000 })
  await page.waitForFunction(() => (window as any).__THREE_GAME_DIAGNOSTICS__?.().avatars?.loaded === true, undefined, { timeout: 15000 })
  await page.waitForTimeout(1500)

  const hands = await page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__().layout.hands)
  expect(hands.length).toBe(6) // 3 台 × 左右手

  // 手垂在身体两侧下方：y 低于腰高（肩≈1.9 世界单位），且不在桌心（距中心>1）
  for (const h of hands) {
    expect(h.y, `${h.bone}.y`).toBeLessThan(1.2)
    expect(h.y, `${h.bone}.y`).toBeGreaterThan(0)
    expect(Math.hypot(h.x, h.z), `${h.bone}.r`).toBeGreaterThan(1.0)
  }

  // 每台机器人的两只手应在相反两侧（垂直方向相反）：按座位方向区分
  // seat1(下家,+x) 左右手 z 相反；seat2(队友,+z) 左右手 x 相反；seat3(上家,-x) 左右手 z 相反
  const seat1 = hands.filter((h: { x: number }) => h.x > 2)
  const seat2 = hands.filter((h: { z: number }) => h.z < -2)
  const seat3 = hands.filter((h: { x: number }) => h.x < -2)
  expect(seat1.length).toBe(2)
  expect(seat2.length).toBe(2)
  expect(seat3.length).toBe(2)
  // 每台的左右手垂直分量异号（在身体两侧）
  const opposite = (pair: { x: number; z: number }[], axis: 'x' | 'z'): boolean =>
    pair[0][axis] * pair[1][axis] < 0
  expect(opposite(seat1, 'z')).toBe(true)
  expect(opposite(seat2, 'x')).toBe(true)
  expect(opposite(seat3, 'z')).toBe(true)
})
