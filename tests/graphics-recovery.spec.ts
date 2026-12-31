import { test, expect, type Page } from '@playwright/test'
import { interruptGraphics } from './interruptGraphics'
import type { ServerMessage } from '../src/net/protocol'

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

test.describe('内置浏览器长时间丢失 3D 画面', () => {
  test.use({
    viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    userAgent: 'Mozilla/5.0 (Linux; Android 12; HUAWEI; wv) AppleWebKit/537.36 Chrome/87.0.4280.141 Mobile Safari/537.36 MicroMessenger/8.0',
  })

  test('重新加载并回到原桌时取回同一副手牌', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', err => errors.push(err.message))
    const hands: string[][] = []
    page.on('websocket', socket => {
      if (new URL(socket.url()).port !== '8787') return
      socket.on('framereceived', ({payload}) => {
        const message: ServerMessage = JSON.parse(payload.toString())
        if (message.type === 'game_start' || message.type === 'game_sync') {
          hands.push(message.hand.map(card => card.id).sort())
        }
      })
    })
    await page.goto('/')
    await page.locator('.menu-online').tap()
    await page.locator('#player-name').fill('画面恢复')
    await page.locator('#btn-create').tap()
    const room = page.locator('#room-code-display')
    await expect(room).toHaveText(/^\d{4}$/)
    const code = await room.innerText()
    await page.locator('#seat-0').tap()
    await page.locator('#btn-start').tap()
    const liveRoom = page.locator('#hud-room-code')
    const handReady = () => page.waitForFunction(() => {
      const d = window.__THREE_GAME_DIAGNOSTICS__!() as State & { layout: { hand: { valid: boolean } } }
      return !d.handDealing && d.layout.hand.valid
    })
    await expect(liveRoom).toHaveText('房间 ' + code)
    await handReady()
    expect(hands).toHaveLength(1)
    expect(hands[0]).toHaveLength(27)
    // 只模拟上下文回收，不派发恢复事件。房间和手牌使用本机 WebSocket。
    const supported = await page.evaluate(() => {
      const gl = document.querySelector('canvas')!.getContext('webgl2')!
      const ext = gl.getExtension('WEBGL_lose_context')
      ext?.loseContext()
      return !!ext
    })
    expect(supported).toBe(true)
    const status = page.locator('.graphics-status')
    await expect(status).toContainText('正在恢复 3D 画面')
    const reload = status.getByRole('button', { name: '重新加载' })
    await expect(reload).toBeVisible()
    await expect(status).toContainText('回到原来的牌桌')
    await reload.tap()
    const rejoin = page.locator('#front-rejoin')
    await expect(rejoin).toContainText(code)
    await rejoin.tap()
    await expect(status).toHaveCount(0)
    await expect(liveRoom).toHaveText('房间 ' + code)
    await handReady()
    expect(hands).toHaveLength(2)
    expect(hands[1]).toEqual(hands[0])
    expect(errors).toEqual([])
  })
})
