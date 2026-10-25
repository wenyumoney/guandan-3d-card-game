/**
 * 移动端联机大厅适配：横屏手机下大厅容器/座位网格/按钮在视口内、触控高度达标。
 * 说明：Playwright 设备模拟会缩放 getBoundingClientRect（vw 解析 ≠ innerWidth），
 * 故用「相对边界」（元素 rect ⊆ 视口 rect）与「计算样式高度」（真实 CSS px）断言。
 *
 * 运行：npx playwright test tests/online-lobby-mobile.spec.ts
 */
import { test, expect } from '@playwright/test'

async function openLobby(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true)
  const helpClose = page.locator('.menu-help-close')
  if (await helpClose.isVisible().catch(() => false)) await helpClose.click()
  await page.locator('.menu-online').click()
}

async function inBounds(page: import('@playwright/test').Page, sels: string[]) {
  return page.evaluate((sels: string[]) => {
    const out: Record<string, { x: number; y: number; w: number; h: number }> = {}
    for (const s of sels) {
      const r = document.querySelector(s)?.getBoundingClientRect()
      if (r) out[s] = { x: r.x, y: r.y, w: r.width, h: r.height }
    }
    return { vw: window.innerWidth, vh: window.innerHeight, out }
  }, sels)
}

async function cssHeight(page: import('@playwright/test').Page, sel: string) {
  return page.evaluate((s) => parseFloat(getComputedStyle(document.querySelector(s)!).height), sel)
}

test.describe('移动端联机大厅', () => {
  test.describe('华为真横屏 906×420', () => {
    test.use({ viewport: { width: 906, height: 420 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    test('大厅元素在视口内 + 触控达标 + 建房间后房间码/座位不越界', async ({ page }) => {
      await openLobby(page)
      const mode = await inBounds(page, ['.lobby-container', '#btn-create', '#btn-join', '#btn-back', '#join-code', '#player-name'])
      console.log('LOBBY-MODE', JSON.stringify(mode))
      for (const [sel, r] of Object.entries(mode.out)) {
        expect(r.x, `${sel}.x`).toBeGreaterThanOrEqual(0)
        expect(r.y, `${sel}.y`).toBeGreaterThanOrEqual(0)
        expect(r.x + r.w, `${sel}.right`).toBeLessThanOrEqual(mode.vw + 1)
        expect(r.y + r.h, `${sel}.bottom`).toBeLessThanOrEqual(mode.vh + 1)
      }
      // 触控高度用计算样式（真实 CSS px）：主按钮 ≥44，次级 ≥40
      expect(await cssHeight(page, '#btn-create')).toBeGreaterThanOrEqual(44)
      expect(await cssHeight(page, '#btn-join')).toBeGreaterThanOrEqual(40)

      // 创建房间 → 房间码/座位网格/开始按钮在视口内
      await page.locator('#btn-create').click()
      await expect(page.locator('#lobby-room')).toBeVisible()
      const room = await inBounds(page, ['#room-code-display', '.seat-grid', '#btn-start', '#btn-leave'])
      console.log('LOBBY-ROOM', JSON.stringify(room))
      for (const [sel, r] of Object.entries(room.out)) {
        expect(r.x + r.w, `${sel}.right`).toBeLessThanOrEqual(room.vw + 1)
        expect(r.y + r.h, `${sel}.bottom`).toBeLessThanOrEqual(room.vh + 1)
      }
      // 座位网格在容器内
      const seat = await page.evaluate(() => {
        const s = document.querySelector('.seat-grid')!.getBoundingClientRect()
        const c = document.querySelector('.lobby-container')!.getBoundingClientRect()
        return { s: { x: s.x, w: s.width }, c: { x: c.x, w: c.width } }
      })
      console.log('LOBBY-SEAT-IN-CONTAINER', JSON.stringify(seat))
      expect(seat.s.x).toBeGreaterThanOrEqual(seat.c.x - 1)
      expect(seat.s.x + seat.s.w).toBeLessThanOrEqual(seat.c.x + seat.c.w + 1)
      const code = (await page.locator('#room-code-display').textContent())?.trim() ?? ''
      expect(code).toMatch(/^\d{4}$/)
    })
  })

  test.describe('iPhone SE 真横屏 667×375', () => {
    test.use({ viewport: { width: 667, height: 375 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    test('小屏横屏大厅不越界 + 按钮达标', async ({ page }) => {
      await openLobby(page)
      const m = await inBounds(page, ['.lobby-container', '#btn-create'])
      console.log('LOBBY-SE', JSON.stringify(m))
      expect(m.out['.lobby-container'].x + m.out['.lobby-container'].w).toBeLessThanOrEqual(m.vw + 1)
      expect(await cssHeight(page, '#btn-create')).toBeGreaterThanOrEqual(44)
    })
  })
})
