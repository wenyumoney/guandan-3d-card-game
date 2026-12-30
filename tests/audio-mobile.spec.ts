import { expect, test, type Page } from '@playwright/test'

test.use({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true })

const mix = (page: Page) => page.evaluate(() => {
  const state = window.__THREE_GAME_DIAGNOSTICS__!() as { audioMix: ReturnType<import('../src/audio/audio').AudioApi['getMix']> }
  return state.audioMix
})
const time = (page: Page) => page.locator('#table-bgm').evaluate((el: HTMLAudioElement) => el.currentTime)

test('微信桥晚于操作就绪，补试首次被拒的配乐，不重复创建播放器', async ({ page }) => {
  await page.addInitScript(() => {
    let ready = false
    document.addEventListener('WeixinJSBridgeReady', () => { ready = true })
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (!ready) return Promise.reject(new DOMException('媒体未开放', 'NotAllowedError'))
      return play.call(this)
    }
  })
  await page.goto('/')
  await page.locator('.menu-online').tap()
  await expect(page.locator('#table-bgm')).toHaveJSProperty('paused', true)
  await page.evaluate(() => document.dispatchEvent(new Event('WeixinJSBridgeReady')))
  await expect.poll(() => time(page)).toBeGreaterThan(.1)
  await expect(page.locator('audio')).toHaveCount(1)
})

test('没有声像和压缩节点时，实际混音输出有牌声，系统回收音频后再次触控恢复声音', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({ musicVolume: 0, fxVolume: .6 }))
    const native = window.AudioContext
    window.AudioContext = class extends native {
      constructor() {
        super()
        Object.assign(this, { createStereoPanner: undefined, createDynamicsCompressor: undefined })
        const monitor = this.createAnalyser()
        monitor.fftSize = 16384
        const wave = new Float32Array(monitor.fftSize)
        const connect = AudioNode.prototype.connect
        const context = this
        const gain = this.createGain.bind(this)
        this.createGain = function () {
          const node = gain()
          node.connect = new Proxy(connect, {
            apply(target, self, args) {
              if (args[0] === context.destination) Reflect.apply(target, self, [monitor])
              return Reflect.apply(target, self, args)
            },
          })
          return node
        }
        Object.assign(window, {
          stopAudio: () => this.close(),
          hasOutput: () => {
            monitor.getFloatTimeDomainData(wave)
            return wave.some(v => Math.abs(v) > .0001)
          },
        })
      }
    }
  })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(5))
  await page.locator('.menu-start').tap()
  await expect.poll(async () => (await mix(page)).bank).toBe('ready')
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await page.locator('#btn-sort').tap()
  await page.waitForFunction(() => (window as any).hasOutput(), undefined, { timeout: 3000 })
  await page.evaluate(() => (window as any).stopAudio())
  expect((await mix(page)).context).toBe('closed')
  await page.locator('#btn-settings').tap()
  await expect.poll(async () => (await mix(page)).bank).toBe('ready')
  expect((await mix(page)).context).toBe('running')
  expect((await mix(page)).fx).toBeCloseTo(.6)
  await page.locator('#set-music').fill('30')
  await expect.poll(() => time(page)).toBeGreaterThan(.1)
  await expect(page.locator('audio')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('没有 Web Audio 的内嵌页保留配乐、静音、分轨音量和后台暂停', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { AudioContext: undefined, webkitAudioContext: undefined })
    localStorage.setItem('guandan.prefs', JSON.stringify({ volume: .5, musicVolume: .4 }))
  })
  await page.goto('/')
  await page.locator('#front-audio').tap()
  await page.locator('.menu-start').tap()
  await page.evaluate(() => document.dispatchEvent(new Event('WeixinJSBridgeReady')))
  await expect(page.locator('audio')).toHaveCount(0)
  await page.locator('#btn-mute').tap()
  const player = page.locator('#table-bgm')
  await expect.poll(() => time(page)).toBeGreaterThan(.1)
  expect(await player.evaluate((el: HTMLAudioElement) => el.volume)).toBeCloseTo(.18)
  await page.locator('#btn-settings').tap()
  await page.locator('#set-music').fill('0')
  await expect(player).toHaveJSProperty('paused', true)
  await page.locator('#set-music').fill('60')
  await expect(player).toHaveJSProperty('paused', false)
  expect(await player.evaluate((el: HTMLAudioElement) => el.volume)).toBeCloseTo(.27)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(player).toHaveJSProperty('paused', true)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(player).toHaveJSProperty('paused', false)
})

test('分享链接自动回座时先不播，首个拖选手势没有 click 仍解锁声音', async ({ page }) => {
  await page.goto('/')
  await page.locator('.menu-online').tap()
  await page.locator('#btn-create').tap()
  await page.locator('#seat-0').tap()
  await page.locator('#btn-start').tap()
  const room = page.locator('#hud-room-code')
  await expect(room).toHaveText(/房间 \d{4}/)
  const code = (await room.innerText()).slice(-4)
  await page.goto('about:blank')
  await page.goto('/?room=' + code)
  await expect(room).toHaveText('房间 ' + code)
  await page.waitForFunction(() => window.__READY__ && !document.getElementById('preparing'))
  await expect(page.locator('#hud .seat[data-seat="0"] .cnt')).toHaveText('27')
  await page.evaluate(() => {
    document.dispatchEvent(new Event('WeixinJSBridgeReady'))
    document.addEventListener('click', () => document.body.dataset.clicked = 'yes', { capture: true })
  })
  await expect(page.locator('#table-bgm')).toHaveCount(0)
  // 未轮到自己或跟牌时，只有可出的手牌才有拾取点。沿实际手牌区域拖动，
  // 避免假设随机一副一定由玩家先手，或全部 27 张都能压过上家。
  const { width, height } = page.viewportSize()!
  const cdp = await page.context().newCDPSession(page)
  try {
    for (let i = 0; i <= 12; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x: (.2 + .05 * i) * width, y: .79 * height, id: 1 }],
      })
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally { await cdp.detach() }
  expect(await page.evaluate(() => document.body.dataset.clicked)).toBeUndefined()
  await expect.poll(() => time(page)).toBeGreaterThan(.1)
  await expect.poll(async () => (await mix(page)).bank).toBe('ready')
})
