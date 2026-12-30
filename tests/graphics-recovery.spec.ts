import { test, expect, type Page } from '@playwright/test'
import { interruptGraphics } from './interruptGraphics'

type State = {
  quality: string
  handDealing: boolean
  avatars: { loaded: boolean }
  selectedIds: string[]
  state: { counts: number[] }
  layout: { hitPoints: unknown[] }
}

const read = (page: Page) => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!() as State)

// 保留浏览器真实的绘制和触控，只让指定的图形初始化返回空。
async function denyGraphics(page: Page, fault: 'all' | 'msaa') {
  await page.addInitScript(mode => {
    const original = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true, writable: true,
      value(this: HTMLCanvasElement, kind: string, options?: WebGLContextAttributes) {
        if (kind === 'webgl2' && !document.documentElement.hasAttribute('data-retry') &&
            (mode === 'all' || options?.antialias)) return null
        return Reflect.apply(original, this, [kind, options])
      },
    })
  }, fault)
}

test('浏览器暂时不能分配 WebGL 2 时原页重试，邀请房号不丢失', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.setViewportSize({ width: 568, height: 320 })
  await denyGraphics(page, 'all')
  const joins: string[] = []
  await page.routeWebSocket('**/*', socket => socket.onMessage(data => {
    const msg = JSON.parse(data.toString())
    if (msg.type === 'join_room') joins.push(msg.roomCode)
  }))
  await page.goto('/?room=3412')
  const layer = page.locator('.graphics-status')
  await expect(layer).toContainText('WebGL 2')
  await expect(page.locator('#preparing, canvas, #table-bgm, #lobby')).toHaveCount(0)
  await expect(page).toHaveURL(/room=3412/)
  await page.screenshot({ path: info.outputPath('unavailable.png') })
  await page.evaluate(() => document.documentElement.setAttribute('data-retry', '1'))
  await page.getByRole('button', {name: '重新检测'}).click()
  await expect(layer).toHaveCount(0)
  await expect(page.locator('#lobby')).toBeVisible()
  await expect(page.locator('canvas')).toHaveCount(1)
  await expect(page.locator('#hud')).toHaveCount(1)
  await expect.poll(() => joins).toEqual(['3412'])
  expect(errors).toEqual([])
})

for (const touch of [false, true]) {
  test.describe(touch ? '模拟手机降档与现场生成环境光' : 'PC 预过滤环境光', () => {
    test.use({
      viewport: touch ? {width: 390, height: 844} : {width: 1280, height: 720},
      isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1,
    })
    test('显存丢失时拦截误出牌，恢复后保留选择并继续出牌', async ({ page }, info) => {
      const errors: string[] = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('console', msg => {
        if (/GL_INVALID|INVALID_OPERATION|Shader Error/i.test(msg.text())) errors.push(msg.text())
      })
      if (touch) {
        await denyGraphics(page, 'msaa')
        await page.addInitScript(() => { Object.defineProperty(window, 'DecompressionStream', { value: undefined }) })
      }
      await page.goto('/')
      await page.waitForFunction(() => window.__READY__)
      await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(5))
      const press = (selector: string) => touch ? page.locator(selector).tap() : page.locator(selector).click()
      await press('.menu-start')
      await page.waitForFunction(() => {
        const d = window.__THREE_GAME_DIAGNOSTICS__!() as State
        return d.avatars.loaded && !d.handDealing && d.layout.hitPoints.length === 27
      })
      await press('#btn-hint')
      const before = await read(page)
      expect(before.selectedIds.length).toBeGreaterThan(0)
      expect(before.quality).toBe(touch ? 'low' : 'medium')
      const restore = await interruptGraphics(page)
      test.skip(!restore, '该浏览器无法模拟 WebGL 上下文丢失')
      await page.locator('canvas').focus()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Space')
      await page.screenshot({ path: info.outputPath('lost.png') })
      expect((await read(page)).selectedIds).toEqual(before.selectedIds)
      await restore!()
      await page.screenshot({ path: info.outputPath('restored.png') })
      const restored = await read(page)
      expect(restored.selectedIds).toEqual(before.selectedIds)
      expect(restored.state.counts[0]).toBe(27)
      await press('#btn-play')
      await expect.poll(async () => (await read(page)).state.counts[0]).toBe(27 - before.selectedIds.length)
      expect(errors).toEqual([])
    })
  })
}
