import { expect, test, type Page } from '@playwright/test'

test.use({
  viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 12; HUAWEI; wv) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Version/4.0 Chrome/109.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0',
})

const player = (page: Page) => page.locator('#table-bgm')
async function playing(page: Page) {
  await expect(player(page)).toHaveCount(1)
  await expect(player(page)).toHaveJSProperty('paused', false)
  await expect.poll(() => player(page).evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(.15)
}

test('微信媒体节点持续报错时，联机入口仍能播放背景音乐', async ({ page }) => {
  await page.addInitScript(() => {
    AudioContext.prototype.createMediaElementSource = () => {
      throw new DOMException('无法接入媒体节点', 'InvalidStateError')
    }
  })
  await page.goto('/')
  await page.locator('.menu-online').tap()
  await playing(page)
})

test('微信混音器无法启动时，配乐可静音、换曲并在后台暂停', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => {
    const unavailable = new Proxy(AudioContext, {
      construct() { throw new DOMException('混音器不可用', 'NotSupportedError') },
    })
    Object.assign(window, { AudioContext: unavailable, webkitAudioContext: unavailable })
  })
  await page.goto('/')
  await page.locator('.menu-start').tap()
  await playing(page)
  const music = player(page)
  await page.locator('#btn-mute').tap()
  await expect(music).toHaveJSProperty('paused', true)
  await page.locator('#btn-mute').tap()
  await playing(page)
  await page.locator('#btn-settings').tap()
  await page.locator('[data-track=night]').tap()
  await expect(music).toHaveJSProperty('currentSrc', new URL('/audio/night-table-mobile.mp3', page.url()).href)
  await playing(page)
  await page.locator('#set-music').fill('0')
  await expect(music).toHaveJSProperty('paused', true)
  await page.locator('#set-music').fill('40')
  await playing(page)
  const volume = () => music.evaluate((el: HTMLAudioElement) => el.volume)
  const before = await volume()
  expect(before).toBeGreaterThan(0)
  await page.locator('#set-vol').fill('50')
  await expect.poll(volume).toBeCloseTo(before / 2, 2)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(music).toHaveJSProperty('paused', true)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await playing(page)
  await expect(page.locator('audio')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('微信媒体节点输出全零时，单独采集原生背景音乐仍有真实波形', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({ musicVolume: .5, fxVolume: 0, rainVolume: 0 }))
    // 模拟桥接成功但无信号。即使此时媒体进度在走，绑定该节点的曲目仍听不到。
    const attach = AudioContext.prototype.createMediaElementSource
    AudioContext.prototype.createMediaElementSource = function (el) {
      const source = attach.call(this, el)
      const silent = this.createGain()
      silent.gain.value = 0
      source.connect(silent)
      el.setAttribute('data-silent-route', 'yes')
      return silent as unknown as MediaElementAudioSourceNode
    }
  })
  await page.goto('/')
  await page.locator('.menu-online').tap()
  await playing(page)
  const music = player(page)
  await expect(music).not.toHaveAttribute('data-silent-route', 'yes')
  await expect(music).toHaveJSProperty('muted', false)
  // 单独从此媒体元素读解码波形，既不采集麦克风，也不含牌局和雨声总线。
  const rms = await music.evaluate(async (el: HTMLAudioElement) => {
    const stream = (el as HTMLAudioElement & { captureStream(): MediaStream }).captureStream()
    const ctx = new AudioContext()
    try {
      const meter = ctx.createAnalyser()
      ctx.createMediaStreamSource(stream).connect(meter)
      await ctx.resume()
      const buffer = new Float32Array(meter.fftSize)
      const end = performance.now() + 5000
      let peak = 0
      do {
        await new Promise(resolve => setTimeout(resolve, 60))
        meter.getFloatTimeDomainData(buffer)
        peak = Math.max(peak, Math.sqrt(buffer.reduce((sum, v) => sum + v * v, 0) / buffer.length))
      } while (peak < .001 && performance.now() < end)
      return peak
    } finally {
      for (const track of stream.getTracks()) track.stop()
      await ctx.close()
    }
  })
  expect(rms).toBeGreaterThan(.0001)
})

async function monitorBackup(page: Page) {
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect
    const meters: AnalyserNode[] = []
    AudioNode.prototype.connect = new Proxy(connect, {
      apply(fn, node: AudioNode, args) {
        if (args[0] === node.context.destination) {
          const meter = node.context.createAnalyser()
          Reflect.apply(fn,node,[meter])
          meters.push(meter)
        }
        return Reflect.apply(fn,node,args)
      },
    })
    Object.assign(window, { sounding: () => meters.filter(meter => {
      const samples = new Float32Array(meter.fftSize)
      meter.getFloatTimeDomainData(samples)
      return samples.some(x => Math.abs(x) > .001)
    }).length })
  })
  return () => page.evaluate(() => (window as unknown as {sounding(): number}).sounding())
}

test('微信原生播放被拒，备用播放只有配乐信号，静音和回前台不叠音', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({fxVolume:0, rainVolume:0}))
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      if (this.id === 'table-bgm') return Promise.reject(new DOMException('播放被拒', 'NotAllowedError'))
      return play.call(this)
    }
  })
  const voices = await monitorBackup(page)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('/')
  await page.locator('.menu-start').tap()
  await expect(page.locator('#btn-retry-music')).toHaveAttribute('data-state','backup')
  await expect.poll(voices).toBe(1)
  await expect(player(page)).toHaveCount(0)
  await page.locator('#btn-mute').tap()
  await expect.poll(voices).toBe(0)
  await page.locator('#btn-mute').tap()
  await expect.poll(voices).toBe(1)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {value:true, configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(voices).toBe(0)
  await page.evaluate(() => {
    Reflect.deleteProperty(document,'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(voices).toBe(1)
  await page.locator('#btn-settings').tap()
  await page.locator('#set-music').fill('0')
  await expect.poll(voices).toBe(0)
  expect(errors).toEqual([])
})

// 用真实解码器和媒体元素，模拟手机 Web Audio 晚于原生播放出错才变为 running。
async function deferWechatContext(page: Page) {
  await page.addInitScript(() => {
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state')!
    let context: AudioContext | undefined
    let ready = true
    Object.defineProperty(AudioContext.prototype, 'state', {
      ...state,
      get(this: AudioContext) {
        context = this
        const actual = state.get!.call(this)
        return actual === 'running' && !ready ? 'suspended' : actual
      },
    })
    Object.assign(globalThis, { setWechatContextReady(value: boolean) {
      ready = value
      context?.dispatchEvent(new Event('statechange'))
    } })
  })
  return (ready: boolean) => page.evaluate(value => {
    const browser = window as unknown as { setWechatContextReady(ready: boolean): void }
    browser.setWechatContextReady(value)
  }, ready)
}

test('微信原生播放先失败，稍晚恢复的混音器自动接续备用播放', async ({ page }) => {
  const contextReady = await deferWechatContext(page)
  await page.addInitScript(() => {
    const original = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      if (this.id === 'table-bgm') return Promise.reject(new DOMException('原生播放不可用', 'NotAllowedError'))
      return original.call(this)
    }
  })
  await page.goto('/')
  await contextReady(false)
  await page.locator('#front-music').tap()
  await expect(page.locator('#front-music')).toHaveText('重试音乐')
  await contextReady(true)
  await expect(page.locator('#front-music')).toHaveText('暂停音乐')
  await expect(player(page)).toHaveCount(0)
})

test('微信备用播放在回前台后等待混音器恢复，保留播放方式', async ({ page }) => {
  const contextReady = await deferWechatContext(page)
  await page.goto('/')
  await page.locator('.menu-start').tap()
  await playing(page)
  await page.locator('#btn-settings').tap()
  const retry = page.locator('#btn-retry-music')
  await retry.tap()
  await expect(retry).toHaveAttribute('data-state', 'backup')
  const visibility = (hidden: boolean) => page.evaluate(isHidden => {
    Object.defineProperty(document, 'hidden', { value: isHidden, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await visibility(true)
  await expect(retry).toHaveAttribute('data-state', 'off')
  await contextReady(false)
  await visibility(false)
  await expect(player(page)).toHaveCount(0)
  await contextReady(true)
  await expect(retry).toHaveAttribute('data-state', 'backup')
  await expect(player(page)).toHaveCount(0)
})

test('微信备用解码挂起超过时限，允许重试且迟到的解码不叠音', async ({ page }) => {
  const voices = await monitorBackup(page)
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({ fxVolume: 0, rainVolume: 0 }))
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (this.id === 'table-bgm') return Promise.reject(new DOMException('原生播放不可用', 'NotAllowedError'))
      return play.call(this)
    }
    let expire: (() => void) | undefined
    window.setTimeout = new Proxy(window.setTimeout, {
      apply(fn, _receiver, args) {
        const id = Reflect.apply(fn, window, args)
        const [handler, delay, ...params] = args
        if (delay === 30_000 && typeof handler === 'function') expire = () => {
          window.clearTimeout(id)
          handler(...params)
        }
        return id
      },
    })
    let decodedStarts = 0
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      decodedStarts++
      return start.apply(this, args)
    }
    let release: (() => Promise<void>) | undefined
    const decode = OfflineAudioContext.prototype.decodeAudioData
    OfflineAudioContext.prototype.decodeAudioData = function (bytes, ...callbacks) {
      const decoded = decode.call(this, bytes, ...callbacks)
      if (release) return decoded
      // 音频数据使用真实解码，只挂起首个结果的交付。
      return new Promise<AudioBuffer>((resolve, reject) => {
        release = () => decoded.then(resolve, reject).then(() => {})
      })
    }
    Object.assign(window, { decodeProbe: {
      get held() { return !!release },
      get starts() { return decodedStarts },
      expire: () => expire?.(),
      release: () => release?.(),
    } })
  })
  type DecodeProbe = { decodeProbe: { held: boolean; starts: number; expire(): void; release(): Promise<void> } }
  await page.goto('/')
  await page.locator('#front-music').tap()
  await page.waitForFunction(() => (window as unknown as DecodeProbe).decodeProbe.held)
  await expect(page.locator('#front-music')).toHaveText('载入音乐…')
  await page.evaluate(() => (window as unknown as DecodeProbe).decodeProbe.expire())
  await expect(page.locator('#front-music')).toHaveText('重试音乐')
  expect(await voices()).toBe(0)
  await page.locator('#front-music').tap()
  await expect(page.locator('#front-music')).toHaveText('暂停音乐')
  await expect.poll(voices).toBe(1)
  const starts = await page.evaluate(async () => {
    const probe = (window as unknown as DecodeProbe).decodeProbe
    await probe.release()
    return probe.starts
  })
  expect(starts).toBe(1)
  await expect.poll(voices).toBe(1)
  await expect(player(page)).toHaveCount(0)
})

test('不支持流式读取的微信拒绝长度不符的曲目，重试保留手动播放器', async ({ page }) => {
  const voices = await monitorBackup(page)
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({ fxVolume: 0, rainVolume: 0, wechatMusicBackup: true }))
    const fetchAudio = window.fetch.bind(window)
    let truncate = true
    window.fetch = async function (input, init) {
      const response = await fetchAudio(input, init)
      if (truncate && String(input).includes('?playback=decoded')) {
        truncate = false
        const bytes = await response.arrayBuffer()
        const partial = bytes.slice(0, Math.floor(bytes.byteLength / 3))
        Object.defineProperties(response, {
          body: { value: null },
          arrayBuffer: { value: async () => partial },
        })
      }
      return response
    }
  })
  await page.goto('/')
  await page.locator('#front-music').tap()
  await expect(page.locator('#front-music')).toHaveText('重试音乐')
  expect(await voices()).toBe(0)
  await page.locator('#front-music').tap()
  await expect(page.locator('#front-music')).toHaveText('暂停音乐')
  await expect.poll(voices).toBe(1)
  await expect(page.locator('#btn-retry-music')).toHaveAttribute('data-state', 'backup')
  await expect(player(page)).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('guandan.prefs')!).wechatMusicBackup)).toBe(true)
})

test('微信播放请求一直挂起，连续触控也能在限时后自动切换', async ({page}) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      if (this.id === 'table-bgm') {
        document.body.dataset.attempts = String(Number(document.body.dataset.attempts || 0) + 1)
        return new Promise<void>(() => {})
      }
      return play.call(this)
    }
  })
  await page.goto('/')
  let decoding = false
  page.on('request', request => {
    if (request.url().endsWith('/misty-bridge-mobile.mp3?playback=decoded')) decoding = true
  })
  await page.locator('.menu-start').tap()
  await page.locator('#btn-settings').tap()
  await expect(page.locator('body')).toHaveAttribute('data-attempts','1')
  // 先断言及时发起备用播放，再单独检查网络读取和解码完成。
  await expect.poll(() => decoding, {timeout: 9000}).toBe(true)
  await expect(page.locator('#btn-retry-music')).toHaveAttribute('data-state','backup', {timeout: 30000})
  await expect(player(page)).toHaveCount(0)
})

test('微信首页明确开启音乐并在设置里手动切换两种播放器', async ({page},info) => {
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({muted:true,volume:0,musicVolume:0,fxVolume:0}))
  })
  const decodedUrls: string[] = []
  await page.route('**/audio/misty-bridge-mobile.mp3*', async route => {
    const request = route.request()
    if (request.resourceType() === 'fetch') {
      decodedUrls.push(request.url())
      // 复现中途停止原生播放后，再读相同地址只能读到部分缓存的情况。
      if (!new URL(request.url()).search) {
        await route.fulfill({status:206, body:'truncated'})
        return
      }
    }
    await route.continue()
  })
  await page.setViewportSize({width: 360,height: 780})
  await page.goto('/')
  await page.locator('.menu-online').tap()
  await expect(player(page)).toHaveCount(0)
  await page.locator('#btn-back').tap()
  await expect(page.locator('#front-music')).toHaveText('开启声音')
  await page.screenshot({path:info.outputPath('music-start.png')})
  await page.locator('#front-music').tap()
  await playing(page)
  await expect(page.locator('#front-music')).toHaveAttribute('aria-pressed','true')
  await page.locator('#front-music').tap()
  await expect(player(page)).toHaveJSProperty('paused',true)
  await page.locator('#front-music').tap()
  await playing(page)
  await page.locator('.menu-start').tap()
  await page.locator('#btn-settings').tap()
  const retry = page.locator('#btn-retry-music')
  await expect(retry).toHaveText('备用播放')
  await page.screenshot({path:info.outputPath('music-settings.png')})
  await retry.tap()
  await expect(retry).toHaveText('切回默认')
  expect(decodedUrls).toEqual([new URL('/audio/misty-bridge-mobile.mp3?playback=decoded', page.url()).href])
  await expect(player(page)).toHaveCount(0)
  await retry.tap()
  await playing(page)
  await expect(retry).toHaveText('备用播放')
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('guandan.prefs')!))
  expect(prefs).toMatchObject({muted:false,volume:1,fxVolume:0})
  expect(prefs.musicVolume).toBeGreaterThan(0)
})

test('微信重新打开页面时记住手动选择的播放器，等触控后才播放', async ({ context, page }) => {
  const openAndEnter = async (p: Page) => {
    await p.goto('/')
    await expect(p.locator('#front-music')).toHaveAttribute('aria-pressed', 'false')
    await expect(player(p)).toHaveCount(0)
    await p.locator('.menu-start').tap()
  }
  await openAndEnter(page)
  await playing(page)
  await page.locator('#btn-settings').tap()
  await page.locator('#btn-retry-music').tap()
  await expect(page.locator('#btn-retry-music')).toHaveAttribute('data-state', 'backup')
  await page.close()

  const reopened = await context.newPage()
  await openAndEnter(reopened)
  await expect(reopened.locator('#btn-retry-music')).toHaveAttribute('data-state', 'backup')
  await expect(player(reopened)).toHaveCount(0)
  await reopened.locator('#btn-settings').tap()
  await reopened.locator('#btn-retry-music').tap()
  await playing(reopened)
  await reopened.close()

  const defaultPlayer = await context.newPage()
  await openAndEnter(defaultPlayer)
  await playing(defaultPlayer)
})

test('微信备用曲目载入期间静音，迟到的响应不会在后台或静音时出声', async ({page}) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let buffered = false
  await page.route('**/audio/misty-bridge-mobile.mp3*', async route => {
    if (route.request().resourceType() === 'fetch') {
      buffered = true
      await held
    }
    await route.continue().catch(() => {})
  })
  try {
    await page.goto('/')
    await page.locator('.menu-start').tap()
    await playing(page)
    await page.locator('#btn-settings').tap()
    const retry = page.locator('#btn-retry-music')
    await retry.tap()
    await expect.poll(() => buffered).toBe(true)
    await page.locator('#set-music').fill('0')
    release()
    await expect(retry).toHaveAttribute('data-state','off')
    await page.locator('[data-track=night]').tap()
    await expect(player(page)).toHaveCount(0)
    await expect(retry).toHaveAttribute('data-state','off')
    await page.locator('#set-music').fill('40')
    await expect(retry).toHaveAttribute('data-state','backup')
    await retry.tap()
    await playing(page)
    await expect(player(page)).toHaveJSProperty('currentSrc', new URL('/audio/night-table-mobile.mp3', page.url()).href)
  } finally { release() }
})

test('微信首包慢于 6.5 秒时保留原媒体请求，不抢先中断改下整首', async ({page}) => {
  let media = 0, alternate = 0
  await page.route('**/audio/misty-bridge-mobile.mp3*', async route => {
    if (route.request().resourceType() === 'media') {
      if (++media === 1) await new Promise(resolve => setTimeout(resolve, 7200))
    } else alternate++
    await route.continue().catch(() => {})
  })
  await page.goto('/')
  await page.locator('#front-music').tap()
  await expect(page.locator('#front-music')).toHaveText('载入音乐…')
  await playing(page)
  expect(media).toBeGreaterThan(0)
  expect(alternate).toBe(0)
})

test('微信原生播放器时间在走但音量锁为零时切换到单一有信号的通道', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({fxVolume:0, rainVolume:0}))
    const start = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (this.id === 'table-bgm') {
        this.volume = 0
        Object.defineProperty(this, 'volume', { get: () => 0, set: () => {} })
      }
      return start.call(this)
    }
  })
  const voices = await monitorBackup(page)
  await page.goto('/')
  await page.locator('.menu-start').tap()
  await expect.poll(voices).toBe(1)
  await expect(player(page)).toHaveCount(0)
  await expect(page.locator('#btn-retry-music')).toHaveAttribute('data-state', 'backup')
  await page.locator('#btn-mute').tap()
  await expect.poll(voices).toBe(0)
})

test('微信 WAV 解码一直挂起时，真实出牌音效仍有信号', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({musicVolume:0, fxVolume:.85, rainVolume:0}))
    const decode = AudioContext.prototype.decodeAudioData
    AudioContext.prototype.decodeAudioData = function (bytes, ...callbacks) {
      if (new DataView(bytes).getUint32(0) === 0x52494646) return new Promise<AudioBuffer>(() => {})
      return decode.call(this,bytes,...callbacks)
    }
  })
  const voices = await monitorBackup(page)
  await page.goto('/')
  await page.evaluate(async () => {
    const url = '/src/audio/audio.ts'
    const audio = (await import(url)).createAudio()
    audio.setMusicVolume(0)
    audio.unlock()
    Object.assign(window, { testFx: audio })
  })
  type Probe = {testFx: {getMix():{bank:string}; play():void; land(seat:number,count:number):void}}
  await expect.poll(() => page.evaluate(() => (window as unknown as Probe).testFx.getMix().bank)).toBe('ready')
  await page.evaluate(() => {
    const { testFx } = window as unknown as Probe
    testFx.play()
    testFx.land(0,3)
  })
  await expect.poll(voices, { intervals: [20,40] }).toBe(1)
  await expect(player(page)).toHaveCount(0)
})

test('安卓内置浏览器缺少微信标记，媒体接线失败时仍能独立播放音乐', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', {value:navigator.userAgent.replace(/MicroMessenger.+/,'')})
    AudioContext.prototype.createMediaElementSource = () => { throw Error('媒体接线失败') }
  })
  await page.goto('/')
  await page.locator('.menu-start').tap()
  await playing(page)
  await expect(player(page)).toHaveJSProperty('currentSrc', new URL('/audio/misty-bridge-mobile.mp3', page.url()).href)
})

test('恢复声音重建冻结的混音器，绕过受阻的音乐和音效地址且不叠音', async ({ page }) => {
  const voices = await monitorBackup(page)
  const requests: string[] = []
  page.on('request', request => {
    if (request.url().includes('/compat/')) requests.push(new URL(request.url()).pathname)
  })
  await page.route('/audio/*', route => route.abort())
  await page.addInitScript(() => {
    const original = AudioNode.prototype.connect
    let frozen: BaseAudioContext | undefined
    AudioNode.prototype.connect = new Proxy(original, {
      apply(fn, node: AudioNode, args) {
        if (args[0] === node.context.destination) {
          frozen ??= node.context
          if (frozen === node.context) return args[0]
        }
        return Reflect.apply(fn, node, args)
      },
    })
    Object.assign(window, { firstState: () => frozen?.state })
  })
  await page.goto('/')
  type Probe = {audioProbe: import('../src/audio/audio').AudioApi; firstState():AudioContextState }
  await page.evaluate(async () => {
    const url = '/src/audio/audio.ts'
    const audioProbe = (await import(url)).createAudio()
    Object.assign(window, { audioProbe })
    audioProbe.unlock()
    audioProbe.selectMusicOutput('decoded')
    audioProbe.startBgm()
  })
  const mix = () => page.evaluate(() => (window as unknown as Probe).audioProbe.getMix())
  await expect.poll(async () => (await mix()).bank).toBe('error')
  expect(requests).toEqual([])
  expect(await voices()).toBe(0)
  await page.evaluate(() => (window as unknown as Probe).audioProbe.recoverSound!())
  await expect.poll(() => page.evaluate(() => (window as unknown as Probe).firstState())).toBe('closed')
  await expect.poll(async () => (await mix()).bank).toBe('ready')
  await expect.poll(async () => (await mix()).lastCue).toBe('jade')
  await expect.poll(voices).toBe(1)
  await expect.poll(() => requests.slice().sort()).toEqual(['/compat/misty-bridge-mobile.bin','/compat/teahouse-foley.bin'])
  await page.evaluate(() => (window as unknown as Probe).audioProbe.setFxVolume(0))
  await expect.poll(voices).toBe(1)
  await page.evaluate(() => (window as unknown as Probe).audioProbe.setMusicVolume(0))
  await expect.poll(voices).toBe(0)
  await page.evaluate(() => {
    const { audioProbe } = window as unknown as Probe
    audioProbe.setFxVolume(.9)
    audioProbe.land(0,3)
  })
  await expect.poll(voices, {intervals:[20,40]}).toBe(1)
  await page.evaluate(() => (window as unknown as Probe).audioProbe.setMuted(true))
  await expect.poll(voices).toBe(0)
  expect(requests).toHaveLength(2)
})

test('微信点恢复声音立即绕过卡住的原件，先听到独立试音再听到音乐', async ({ page }) => {
  const voices = await monitorBackup(page)
  let releaseOriginal!: () => void, releaseMusic!: () => void
  const hold = new Promise<void>(resolve => { releaseOriginal = resolve })
  const music = new Promise<void>(resolve => { releaseMusic = resolve })
  const originals: string[] = []
  await page.route('/audio/*', async route => {
    originals.push(new URL(route.request().url()).pathname)
    await hold
    await route.abort().catch(() => {})
  })
  await page.route('/compat/misty-bridge-mobile.bin', async route => {
    await music
    await route.continue().catch(() => {})
  })
  try {
    await page.goto('/')
    await page.locator('.menu-start').tap()
    await page.locator('#btn-settings').tap()
    await expect.poll(() => originals.slice().sort()).toEqual(['/audio/misty-bridge-mobile.mp3','/audio/teahouse-foley.wav'])
    await page.locator('#btn-recover-sound').tap()
    await expect.poll(voices, {intervals:[15,25],timeout:3500}).toBe(1)
    await expect.poll(voices).toBe(0)
    expect(originals).toHaveLength(2)
    releaseMusic()
    await expect(page.locator('#btn-retry-music')).toHaveAttribute('data-state','backup')
    await expect.poll(voices).toBe(1)
    await expect(player(page)).toHaveCount(0)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('guandan.prefs') || '{}').wechatMusicBackup)).toBeUndefined()
    releaseOriginal()
    await page.locator('#set-music').fill('0')
    await expect.poll(voices).toBe(0)
  } finally {
    releaseOriginal()
    releaseMusic()
  }
})
