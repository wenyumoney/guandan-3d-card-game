import { expect, test, type Page } from '@playwright/test'

type Target = { id: string; rank: string; x: number; y: number }
type Diagnostics = {
  state: { current: number; counts: number[]; tableType: string | null }
  selectedIds: string[]
  handDealing: boolean
  layout: { hitPoints: Target[] }
}
type TestWindow = Omit<typeof window, '__THREE_GAME_DIAGNOSTICS__'> & {
  __THREE_GAME_DIAGNOSTICS__(): Diagnostics
  __THREE_GAME_TEST_HOOKS__: { seed(n: number): void }
}

// 钩子仅用于复现同一手牌和观察结果。所有选牌均经浏览器输入、画布拾取和游戏规则。
const inspect = (page: Page) => page.evaluate(() => (window as TestWindow).__THREE_GAME_DIAGNOSTICS__())

async function expectSelected(page: Page, targets: Target[]) {
  await expect.poll(async () => (await inspect(page)).selectedIds.sort()).toEqual(targets.map((p) => p.id).sort())
}

// Playwright 的 touchscreen 仅提供 tap。用 Chromium 的触摸输入走真实 pointer 事件链。
async function touchGesture(page: Page, start: Target, end?: Target) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ x: x!, y: y!, id: 1 }],
    })
  try {
    await send('touchStart', start.x, start.y)
    if (end) {
      for (let i = 1; i <= 5; i++) {
        await send('touchMove', start.x + (end.x - start.x) * i / 5, start.y + (end.y - start.y) * i / 5)
      }
    } else {
      // 长按直到游戏扩选同点牌，避免依赖固定帧率或计时器实际延迟。
      await expect.poll(async () => (await inspect(page)).selectedIds.length, { timeout: 3000 }).toBeGreaterThan(1)
    }
  } finally {
    await send('touchEnd')
    await cdp.detach()
  }
}

for (const profile of [
  { name: '桌面鼠标', width: 1280, height: 720, touch: false },
  { name: '手机横屏', width: 844, height: 390, touch: true },
  { name: '手机竖屏旋转', width: 390, height: 844, touch: true },
]) {
  const { width, height, touch } = profile
  test.describe(profile.name, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 })

    test(`点按、取消、拖选、重选、${touch ? '长按' : '双击'}同点并出牌`, async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      const pressButton = (selector: string) => touch ? page.locator(selector).tap() : page.locator(selector).click()
      const tap = (x: number, y: number) => touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
      await page.goto('/')
      await page.locator('.menu-start').waitFor()
      // 首副翻到红桃 4，人类领出。手中有两张 4、相邻单张 10 和 J、三张 6。
      await page.evaluate(() => (window as TestWindow).__THREE_GAME_TEST_HOOKS__.seed(5))
      await pressButton('.menu-start')
      await expect(page.locator('#btn-hint')).toBeEnabled()
      const start = await inspect(page)
      expect(start.handDealing).toBe(false)
      expect(start.state.current).toBe(0)
      expect(start.state.tableType).toBeNull()
      expect(start.layout.hitPoints).toHaveLength(27)
      const rank = (r: string) => start.layout.hitPoints.filter((p) => p.rank === r)

      // 旋转后画面上缘位于物理视口右侧。点被前排压住的那张牌的可见部分。
      const fours = rank('4').sort((a, b) => width < height ? b.x - a.x : a.y - b.y)
      expect(fours).toHaveLength(2)
      await tap(fours[0].x, fours[0].y)
      await expectSelected(page, [fours[0]])
      await expect(page.locator('#btn-play')).toBeEnabled()
      await tap(width / 2, height / 2)
      await expectSelected(page, [])
      await expect(page.locator('#btn-play')).toBeDisabled()

      const ten = rank('10')[0]
      const jack = rank('J')[0]
      // 快速拖选后马上轻触操作条，手机浏览器可能省略合成 click。每次只允许激活一次。
      await page.evaluate(() => {
        const clear = document.querySelector('#btn-clear')!
        clear.addEventListener('click', () => clear.setAttribute('data-taps', String(1 + Number(clear.getAttribute('data-taps')))))
      })
      for (let i = 0; i < (touch ? 5 : 1); i++) {
        if (touch) await touchGesture(page, ten, jack)
        else {
          await page.mouse.move(ten.x, ten.y)
          await page.mouse.down()
          await page.mouse.move(jack.x, jack.y, { steps: 5 })
          await page.mouse.up()
        }
        await expectSelected(page, [ten, jack])
        await expect(page.locator('#btn-play')).toBeDisabled()
        await pressButton('#btn-clear')
        await expectSelected(page, [])
        await expect(page.locator('#btn-clear')).toHaveAttribute('data-taps', String(i+1))
      }

      const sixes = rank('6')
      expect(sixes).toHaveLength(3)
      if (touch) await touchGesture(page, sixes[0])
      else await page.mouse.dblclick(sixes[0].x, sixes[0].y)
      await expectSelected(page, sixes)
      await pressButton('#btn-play')
      await expect.poll(async () => (await inspect(page)).state.counts[0]).toBe(24)
      await expectSelected(page, [])
      expect(errors).toEqual([])
    })
  })
}

// 在 Chromium 中只发送一次 move，模拟低帧率下系统合并了中间的动作。
test.describe('首出时发牌帧迟到', () => {
  test.use({viewport: {width: 844, height: 390}, isMobile: true, hasTouch: true, deviceScaleFactor: 2})
  test('补间暂停时显示轮到你就能立即触摸第 27 张牌', async ({page}) => {
    await page.goto('/')
    await page.waitForFunction(() => window.__READY__)
    await page.evaluate(() => {
      window.__THREE_GAME_TEST_HOOKS__!.seed(5)
      window.__PAUSE__!(true)
    })
    await page.locator('.menu-start').tap()
    await expect(page.locator('#hud-turn')).toHaveText('轮到你')
    const state = await inspect(page)
    expect(state.handDealing).toBe(false)
    expect(state.layout.hitPoints).toHaveLength(27)
    const last = state.layout.hitPoints.at(-1)!
    await page.touchscreen.tap(last.x, last.y)
    await expectSelected(page, [last])
    await page.evaluate(() => window.__PAUSE__!(false))
    await page.locator('#btn-play').tap()
    await expect(page.locator('#hud .seat[data-seat="0"] .cnt')).toHaveText('26')
  })
})

const touchAt = ({x, y}: Target, id = 1) => ({x, y, id})
for (const [width, height, touch] of [
  [1280, 720, false], [844, 390, true], [390, 844, true], [568, 320, true],
] as const) {
  test.describe(`快速划选 ${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 })
    test(`跨列选牌、反向取消、同列划选${touch ? '、第二指干扰' : ''}`, async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto('/')
      await page.locator('.menu-start').waitFor()
      await page.evaluate(() => (window as TestWindow).__THREE_GAME_TEST_HOOKS__.seed(5))
      const press = (selector: string) => touch ? page.locator(selector).tap() : page.locator(selector).click()
      await press('.menu-start')
      await expect(page.locator('#btn-hint')).toBeEnabled()
      await expect.poll(async () => (await inspect(page)).handDealing).toBe(false)
      const cdp = await page.context().newCDPSession(page)
      const drag = async (from: Target, to: Target) => {
        if (touch) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchAt(from)] })
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [touchAt(to)] })
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        } else {
          await page.mouse.move(from.x, from.y)
          await page.mouse.down()
          await page.mouse.move(to.x, to.y)
          await page.mouse.up()
        }
      }
      try {
        const points = (await inspect(page)).layout.hitPoints
        const rank = (r: string) => points.find(p => p.rank === r)!
        const run = ['10', 'J', 'Q', 'K'].map(rank)
        await drag(run[0], run[3])
        await expectSelected(page, run)
        await drag(run[3], run[0])
        await expectSelected(page, [])
        const six = points.filter(p => p.rank === '6')
        expect(six).toHaveLength(3)
        await drag(six[0], six[2])
        await expectSelected(page, six)
        const play = page.locator('#btn-play')
        await expect(play).toBeEnabled()
        // 检查所有渐变色停靠点。窄屏媒体查询曾将金底覆盖成与文字相近的深红。
        const contrast = await play.evaluate(button => {
          const css = getComputedStyle(button)
          const luma = (rgb: string) => {
            const [r,g,b] = rgb.match(/\d+/g)!.slice(0,3).map(digit => {
              const v = Number(digit) / 255
              return v <= .04045 ? v / 12.92 : ((v+.055) / 1.055) ** 2.4
            })
            return .2126*r + .7152*g + .0722*b
          }
          const text = luma(css.color)
          const stops = css.backgroundImage.match(/rgb\([^)]+\)/g) || [css.backgroundColor]
          return Math.min(...stops.map(luma).map(c => (Math.max(text, c)+.05)/(Math.min(text,c)+.05)))
        })
        expect(contrast).toBeGreaterThanOrEqual(4.5)
        await press('#btn-clear')
        await expectSelected(page, [])
        await expect(play).toBeDisabled()
        await expect(play).toHaveCSS('background-image', 'none')
        if (touch) {
          const first = touchAt(run[0]), extra = touchAt(rank('7'), 2)
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] })
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first, touchAt(rank('6'), 2)] })
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [first, extra] })
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [extra] })
          await expectSelected(page, [run[0]])
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [touchAt(run[1])] })
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await expectSelected(page, run.slice(0, 2))
        }
        expect(errors).toEqual([])
      } finally {
        await cdp.detach()
      }
    })
  })
}
