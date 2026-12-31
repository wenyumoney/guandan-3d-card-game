import { expect, test, type Page } from '@playwright/test'

type AudioWindow = Omit<typeof window, '__THREE_GAME_DIAGNOSTICS__'> & {
  __THREE_GAME_DIAGNOSTICS__(): { audioMix: { master: number; music: number; context: string; fx: number; bank: string; samples: number; voices: number; lastCue: string; pan: number } }
}

const mix = (page: Page) => page.evaluate(() => (window as AudioWindow).__THREE_GAME_DIAGNOSTICS__().audioMix)

test('音频初始化暂时失败时仍能开局，下一次手势按原混音恢复', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({ volume: .5, musicVolume: .36, fxVolume: .63 }))
    const Native = window.AudioContext
    window.AudioContext = new Proxy(Native, {
      construct() {
        window.AudioContext = Native
        throw new DOMException('音频设备暂时占用', 'NotSupportedError')
      },
    })
  })
  await page.goto('/')
  await page.locator('.menu-start').click()
  await expect(page.locator('#btn-settings')).toBeVisible()
  await expect(page.locator('#table-bgm')).toHaveCount(0)
  expect(await mix(page)).toMatchObject({context:'idle', master:0, music:0})
  expect(errors).toEqual([])

  await page.locator('#btn-settings').click()
  await expect.poll(async () => (await mix(page)).bank).toBe('ready')
  await expect.poll(async () => (await mix(page)).music).toBeCloseTo(.36, 2)
  expect((await mix(page)).master).toBeCloseTo(.45, 2)
  expect((await mix(page)).fx).toBeCloseTo(.63, 2)
  await expect(page.locator('#table-bgm')).toHaveJSProperty('paused', false)
  expect(errors).toEqual([])
})

test('音乐接线暂时失败时不直放，保留音效和选曲，下一次手势重新接线', async ({ page }) => {
  const errors: string[] = []
  const requests: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', req => {
    if (req.url().endsWith('.mp3')) requests.push(req.url())
  })
  await page.addInitScript(() => {
    const connect = AudioContext.prototype.createMediaElementSource
    const play = HTMLMediaElement.prototype.play
    const routed = new WeakSet<HTMLMediaElement>()
    const probe = { blocked: true, attempts: 0, bypass: 0 }
    Object.assign(window, { routeProbe: probe })
    AudioContext.prototype.createMediaElementSource = function(element) {
      probe.attempts++
      if (probe.blocked) throw new DOMException('暂时无法连接媒体元素', 'InvalidStateError')
      const source = connect.call(this, element)
      routed.add(element)
      return source
    }
    HTMLMediaElement.prototype.play = function() {
      if (!routed.has(this)) {
        probe.bypass++
        return Promise.resolve()
      }
      return play.call(this)
    }
  })
  await page.goto('/')
  await page.locator('.menu-start').click()
  await expect.poll(async () => (await mix(page)).bank).toBe('ready')
  await page.locator('#btn-settings').click()
  await page.locator('[data-track=night]').click()
  const failed = await page.evaluate(() => {
    const probe = (window as any).routeProbe
    probe.blocked = false
    return { attempts: probe.attempts, bypass: probe.bypass }
  })
  expect(failed.bypass).toBe(0)
  expect(failed.attempts).toBeGreaterThan(0)
  await page.locator('#set-music').fill('38')
  await expect(page.locator('#table-bgm')).toHaveCount(0)
  expect((await mix(page)).music).toBe(0)
  expect(requests).toEqual([])
  expect(errors).toEqual([])

  await page.locator('#btn-settings-close').click()
  const music = page.locator('#table-bgm')
  await expect(music).toHaveCount(1)
  await expect(music).toHaveAttribute('src', '/audio/night-table.mp3')
  await expect.poll(() => music.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(.1)
  await expect.poll(async () => (await mix(page)).music).toBeCloseTo(.38, 2)
  await page.locator('#btn-mute').click()
  await expect(music).toHaveJSProperty('paused', true)
  await expect.poll(async () => (await mix(page)).master).toBeCloseTo(0, 2)
  expect(await page.evaluate(() => (window as any).routeProbe)).toMatchObject({
    attempts: failed.attempts + 1, bypass: 0,
  })
  expect(errors).toEqual([])
})

test('背景音乐按需加载，实播后可单独关闭，切后台暂停且能续播', async ({ page }) => {
  const requests: string[] = []
  page.on('request', req => {
    if (req.url().endsWith('/audio/misty-bridge.mp3')) requests.push(req.url())
  })
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('.menu-start').waitFor()
  const bgm = page.locator('audio#table-bgm')
  const time = () => bgm.evaluate((el: HTMLAudioElement) => el.currentTime)
  await expect(bgm).toHaveCount(0)
  expect(requests).toHaveLength(0)

  await page.locator('.menu-start').click()
  await expect(bgm).toHaveJSProperty('loop', true)
  await expect.poll(time, { timeout: 20_000 }).toBeGreaterThan(0.15)
  await expect(bgm).toHaveJSProperty('error', null)
  expect(requests.length).toBeGreaterThan(0)
  await expect.poll(async () => (await mix(page)).context).toBe('running')

  await page.locator('#btn-settings').click()
  const slider = page.locator('#set-music')
  await slider.press('Home')
  await expect(page.locator('#music-label')).toHaveText('关闭')
  await expect(bgm).toHaveJSProperty('paused', true)
  await expect.poll(async () => (await mix(page)).music).toBeCloseTo(0, 2)
  expect((await mix(page)).master).toBeGreaterThan(0)
  const pausedAt = await time()
  await slider.fill('60')
  await expect.poll(async () => (await mix(page)).music).toBeCloseTo(0.6, 2)
  await expect.poll(time).toBeGreaterThan(pausedAt)

  // 无头浏览器不会稳定地因另一个标签置顶而隐藏页面，模拟 Page Visibility API 的变化。
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(bgm).toHaveJSProperty('paused', true)
  const beforeResume = await time()
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(time).toBeGreaterThan(beforeResume)
  await expect(bgm).toHaveCount(1)
})

test('静音、总音量与背景音乐音量分别保存，静音启动不请求音乐，恢复保留原音量', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('.menu-start').click()
  await page.locator('#btn-settings').click()
  const volume = page.locator('#set-vol')
  const music = page.locator('#set-music')
  const mute = page.locator('#btn-mute')
  const bgm = page.locator('audio#table-bgm')
  await volume.fill('50')
  await music.fill('35')
  await expect.poll(async () => (await mix(page)).master).toBeCloseTo(0.45, 2)
  await expect.poll(async () => (await mix(page)).music).toBeCloseTo(0.35, 2)
  await page.locator('#btn-settings-close').click()
  await mute.click()
  await expect(mute).toHaveAttribute('aria-pressed', 'true')
  await expect(bgm).toHaveJSProperty('paused', true)
  await expect.poll(async () => (await mix(page)).master).toBeCloseTo(0, 2)

  await page.reload()
  await page.locator('.menu-start').click()
  await expect(mute).toHaveAttribute('aria-pressed', 'true')
  await page.locator('#btn-settings').click()
  await expect(volume).toHaveValue('50')
  await expect(music).toHaveValue('35')
  await expect(bgm).toHaveCount(0)
  await page.locator('#btn-settings-close').click()
  await mute.click()
  await expect(mute).toHaveAttribute('aria-pressed', 'false')
  await expect(bgm).toHaveJSProperty('paused', false)
  await expect.poll(async () => (await mix(page)).master).toBeCloseTo(0.45, 2)
  await expect.poll(async () => (await mix(page)).music).toBeCloseTo(0.35, 2)
})

test('手机单独关闭音效，重新进入后不请求采样，恢复后从选牌到落桌各触发一次', async ({browser, baseURL}) => {
  const page = await browser.newPage({
    baseURL, viewport: {width:844,height:390}, isMobile:true, hasTouch:true, deviceScaleFactor: 2,
  })
  const files: string[] = []
  page.on('request', req => { if (req.url().endsWith('/audio/teahouse-foley.wav')) files.push(req.url()) })
  try {
    await page.goto('/')
    await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
    await page.locator('.menu-start').tap()
    await page.locator('#btn-settings').tap()
    const fx = page.locator('#set-fx')
    await expect(fx).toHaveValue('72')
    await fx.fill('0')
    await expect(page.locator('#fx-label')).toHaveText('关闭')
    await expect.poll(async () => (await mix(page)).fx).toBeCloseTo(0,2)
    await expect.poll(async () => (await mix(page)).voices).toBe(0)
    expect((await mix(page)).music).toBeGreaterThan(0)
    files.length = 0
    await page.reload()
    await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
    await page.locator('.menu-start').tap()
    await page.locator('#btn-settings').tap()
    await expect(fx).toHaveValue('0')
    await expect(page.locator('#set-music')).toHaveValue('45')
    expect((await mix(page)).bank).toBe('idle')
    expect(files).toHaveLength(0)
    await page.locator('#set-music').fill('0')
    await fx.fill('65')
    await expect.poll(async () => (await mix(page)).bank).toBe('ready')
    await expect.poll(async () => (await mix(page)).fx).toBeCloseTo(.65,2)
    await expect.poll(async () => (await mix(page)).music).toBeCloseTo(0,2)
    await page.locator('#btn-settings-close').tap()
    await page.waitForFunction(() => {
      const d = (window as any).__THREE_GAME_DIAGNOSTICS__()
      return !d.handDealing && d.layout.hitPoints.length === 27
    })
    const {x,y} = await page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__().layout.hitPoints[0])
    const before = (await mix(page)).samples
    await page.touchscreen.tap(x, y)
    await expect.poll(async () => (await mix(page)).samples).toBe(before + 2)
    await page.locator('#btn-play').tap()
    await page.waitForFunction((n) => {
      const s = (window as any).__THREE_GAME_DIAGNOSTICS__().audioMix
      return s.samples >= n + 5 && s.lastCue === 'tap2' && s.pan === 0
    },before)
    expect(files).toHaveLength(1)
  } finally {
    await page.close()
  }
})

test('拟音资源异常不干扰开局和音乐，重试不会触发请求风暴', async ({page}) => {
  let requests = 0
  await page.route('**/audio/teahouse-foley.wav', route => { requests++; return route.abort() })
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('.menu-start').click()
  await expect.poll(async () => (await mix(page)).bank).toBe('error')
  await page.locator('#btn-mute').click()
  await page.locator('#btn-mute').click()
  await expect(page.locator('audio#table-bgm')).toHaveJSProperty('paused',false)
  await page.waitForFunction(() => (window as any).__THREE_GAME_DIAGNOSTICS__().layout.hitPoints.length === 27)
  expect(requests).toBe(1)
  // 首次网络错误的冷却期过后，下一次操作可以重新取得音效文件。
  await page.unroute('**/audio/teahouse-foley.wav')
  await page.waitForTimeout(5150)
  await page.locator('#btn-sort').click()
  await expect.poll(async () => (await mix(page)).bank).toBe('ready')
  await page.locator('#btn-sort').click()
  await expect.poll(async () => (await mix(page)).lastCue).toBe('square')
  await page.locator('#btn-hint').click()
  await page.waitForTimeout(85)
  await page.locator('#btn-clear').click()
  await expect.poll(async () => (await mix(page)).lastCue).toBe('flick4')
  const after = (await mix(page)).samples
  // 空选区的重复撤销不再响第二次。
  await page.waitForTimeout(85)
  await page.keyboard.press('Escape')
  expect((await mix(page)).samples).toBe(after)
})

test('密集触发达到并发上限时保留过 A 提示音，关音立即释放声源',async ({page})=>{
  await page.goto('/')
  const result = await page.evaluate(async()=>{
    const url = '/src/audio/audio.ts'
    const {createAudio} = await import(url)
    const bus = createAudio()
    bus.unlock()
    const until = performance.now()+7000
    while (performance.now()<until && bus.getMix().bank !== 'ready') await new Promise(r=>setTimeout(r,25))
    for (let i=0;i<19;i++) bus.play(0,3)
    const full = bus.getMix()
    bus.bomb(1000,2)
    bus.win(true)
    const end = bus.getMix()
    bus.setMuted(true)
    return {full,end,closed:bus.getMix()}
  })
  expect(result.full.voices).toBe(16)
  expect(result.end.voices).toBe(16)
  expect(result.end.lastCue).toBe('victory')
  expect(result.closed.voices).toBe(0)
})

test('封面第一击可静音，鉴赏和开局继承且不请求音频，开局后可恢复', async ({page})=>{
  const requested = new Set<string>()
  page.on('request', req=>{
    const path = new URL(req.url()).pathname
    if (path.startsWith('/audio/')) requested.add(path)
  })
  await page.goto('/')
  await page.locator('#front-audio').click()
  await expect(page.locator('#front-audio')).toHaveAttribute('aria-pressed','true')
  await page.locator('.menu-gallery-btn').click()
  await expect(page.locator('.gallery-tip')).toContainText('拖动')
  await page.locator('.gallery-stage').click()
  await page.locator('.gallery-close').click()
  await page.locator('.menu-start').click()
  await expect(page.locator('#front-audio')).toBeHidden()
  await expect(page.locator('#btn-mute')).toHaveAttribute('aria-pressed','true')
  expect(requested.size).toBe(0)
  await page.locator('#btn-mute').click()
  await expect.poll(async ()=>(await mix(page)).bank).toBe('ready')
  await expect(page.locator('#table-bgm')).toHaveJSProperty('paused',false)
  expect(requested).toEqual(new Set(['/audio/teahouse-foley.wav','/audio/misty-bridge.mp3']))
})

test('连续出多张牌时轮换抽牌、拂袖与落桌采样，厚牌叠调低落桌音高', async ({ page }) => {
  await page.goto('/')
  const events = await page.evaluate(async () => {
    const url = '/src/audio/audio.ts', sheet = '/src/audio/cues.ts'
    const {createAudio} = await import(url)
    const {CUES, RATE} = await import(sheet)
    const bus = createAudio()
    bus.unlock()
    const deadline = performance.now() + 10000
    while (performance.now() < deadline && bus.getMix().bank !== 'ready') await new Promise(r=>setTimeout(r,25))
    const heard: {key?:string; speed:number}[] = []
    const original = AudioBufferSourceNode.prototype.start
    try {
      AudioBufferSourceNode.prototype.start = function(when,offset,length) {
        const key = Object.keys(CUES).find(k => CUES[k][0] === Math.round((offset ?? 0) * RATE))
        heard.push({ key, speed:this.playbackRate.value })
        original.call(this,when,offset,length)
      }
      for (const count of [2,7,3]) {
        bus.play(0,count)
        bus.land(0,count)
      }
      return heard
    } finally {
      AudioBufferSourceNode.prototype.start = original
      bus.setMuted(true)
    }
  })
  expect(events.map(e=>e.key)).toEqual([
    'pick1','swish1','packet1','tap1',
    'pick2','swish2','packet2','tap1',
    'pick3','swish3','packet1','tap1',
  ])
  expect(events[6].speed).toBeLessThan(events[2].speed)
})

for (const [width, height] of [[1280,720],[568,320],[390,844]]) {
  test('配乐切换、静音选曲、偏好恢复和牌面选择保持 ' + width + '×' + height, async ({browser,baseURL}, info) => {
    const mobile = width < 900
    const page = await browser.newPage({
      baseURL, viewport:{width,height}, deviceScaleFactor:mobile ? 2 : 1,
      hasTouch:mobile, isMobile:mobile,
    })
    const requests: string[] = []
    const errors: string[] = []
    page.on('pageerror', e=>errors.push(e.message))
    page.on('request', req=>{ if (req.url().endsWith('.mp3')) requests.push(new URL(req.url()).pathname) })
    const press = (s:string) => mobile ? page.locator(s).tap() : page.locator(s).click()
    const music = page.locator('#table-bgm')
    const src = () => music.evaluate((m: HTMLAudioElement) => new URL(m.currentSrc).pathname)
    const start = async () => {
      await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
      await press('.menu-start')
      await expect(page.locator('#btn-hint')).toBeEnabled()
      await press('#btn-hint')
      await press('#btn-settings')
    }
    const selected = () => page.evaluate(()=>(window as any).__THREE_GAME_DIAGNOSTICS__().selectedIds)
    try {
      await page.goto('/')
      await press('#front-rain')
      await start()
      const held = await selected()
      expect(held.length).toBeGreaterThan(0)
      await expect(page.locator('[data-track=mist]')).toHaveAttribute('aria-pressed','true')
      await expect.poll(src).toBe('/audio/misty-bridge.mp3')
      expect(requests).not.toContain('/audio/night-table.mp3')
      const bounds = await page.locator('#hud-settings').evaluate(el=>{
        const buttons = Array.from(el.querySelectorAll('[data-track]'),b=>b.getBoundingClientRect())
        return {visible:buttons.every(b=>Math.min(b.height,b.width)>=39 && b.top>=0 && b.left>=0 && b.right<=innerWidth && b.bottom<=innerHeight),
          fits:el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight}
      })
      expect(bounds).toEqual({visible:true, fits:true})
      await page.screenshot({path:info.outputPath('music-'+width+'.png'),scale:'css'})
      await press('[data-track=night]')
      await expect.poll(src).toBe('/audio/night-table.mp3')
      await expect.poll(()=>music.evaluate((el: HTMLAudioElement)=>el.currentTime)).toBeGreaterThan(.16)
      await expect(page.locator('[data-track=night]')).toHaveAttribute('aria-pressed','true')
      await expect(page.locator('audio')).toHaveCount(1)
      await expect.poll(async ()=>(await mix(page)).music).toBeCloseTo(.45,2)
      await page.locator('.tracks').evaluate(el=>{
        for(const id of ['mist','night','mist','night']) el.querySelector<HTMLButtonElement>('[data-track='+id+']')!.click()
      })
      await page.waitForTimeout(270)
      expect(await src()).toBe('/audio/night-table.mp3')
      expect(await music.evaluate((m: HTMLAudioElement)=>m.currentTime)).toBeGreaterThan(.35)
      expect(await selected()).toEqual(held)
      expect(await page.evaluate(()=>(window as any).__THREE_GAME_DIAGNOSTICS__().audioMix.rainPlaying)).toBe(true)
      await page.reload()
      await start()
      await expect.poll(src).toBe('/audio/night-table.mp3')
      await expect(page.locator('[data-track=night]')).toHaveAttribute('aria-pressed','true')
      await page.locator('#set-music').fill('0')
      requests.length=0
      await press('[data-track=mist]')
      await page.waitForTimeout(225)
      expect(requests).not.toContain('/audio/misty-bridge.mp3')
      await expect(music).toHaveJSProperty('paused',true)
      await page.locator('#set-music').fill('38')
      await expect.poll(src).toBe('/audio/misty-bridge.mp3')
      await expect(music).toHaveJSProperty('paused',false)
      await expect.poll(async ()=>(await mix(page)).music).toBeCloseTo(.38,2)
      await press('#btn-settings-close')
      await press('#btn-play')
      await page.waitForFunction(()=>(window as any).__THREE_GAME_DIAGNOSTICS__().state.counts[0]<27)
      expect(errors).toEqual([])
    } finally { await page.close() }
  })
}

test('选中曲目载入失败不阻止音效与出牌，点另一首可播放',async ({page})=>{
  await page.route('**/audio/misty-bridge.mp3',r=>r.fulfill({status:404,body:''}))
  await page.goto('/')
  await page.evaluate(()=>(window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('.menu-start').click()
  await page.waitForFunction(()=>!!document.querySelector('audio')?.error)
  await expect.poll(async ()=>(await mix(page)).bank).toBe('ready')
  await page.locator('#btn-settings').click()
  await page.locator('[data-track=night]').click()
  await page.waitForFunction(()=>document.querySelector('audio')!.currentTime>.2)
  await expect(page.locator('audio')).toHaveCount(1)
  await page.locator('#btn-settings-close').click()
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await page.locator('#btn-hint').click()
  await page.locator('#btn-play').click()
  await page.waitForFunction(()=>(window as any).__THREE_GAME_DIAGNOSTICS__().state.counts[0]<27)
})

test('暂时无法从服务器读取原曲时，下次操作能恢复原曲的真实输出', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('guandan.prefs', JSON.stringify({ fxVolume: 0, rainVolume: 0 }))
    const connect = AudioNode.prototype.connect
    const meters: AnalyserNode[] = []
    AudioNode.prototype.connect = new Proxy(connect, {
      apply(fn, node: AudioNode, args) {
        if (args[0] === node.context.destination) {
          const meter = node.context.createAnalyser()
          Reflect.apply(fn, node, [meter])
          meters.push(meter)
        }
        return Reflect.apply(fn, node, args)
      },
    })
    Object.assign(window, { musicPeak: () => Math.max(0, ...meters.map(meter => {
      const samples = new Float32Array(meter.fftSize)
      meter.getFloatTimeDomainData(samples)
      return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)
    })) })
  })
  let unavailable = true
  let failedRequests = 0
  await page.route('**/audio/misty-bridge.mp3', route => {
    if (unavailable) {
      failedRequests++
      return route.fulfill({ status: 503, body: '' })
    }
    return route.continue()
  })
  await page.goto('/')
  await page.locator('.menu-start').click()
  const player = page.locator('#table-bgm')
  const musicPeak = () => page.evaluate(() => (window as unknown as { musicPeak(): number }).musicPeak())
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.error?.code ?? 0)).toBeGreaterThan(0)
  expect(await musicPeak()).toBe(0)
  expect(failedRequests).toBe(1)
  unavailable = false
  await page.locator('#btn-settings').click()
  await expect.poll(musicPeak).toBeGreaterThan(.001)
  await expect(player).toHaveCount(1)
  await expect(player).toHaveJSProperty('error', null)
})

test('曲目保持不可用时只自动补试一次，重新选择原曲可主动重试', async ({ page }) => {
  let unavailable = true
  let failedRequests = 0
  await page.route('**/audio/misty-bridge.mp3', route => {
    if (unavailable) {
      failedRequests++
      return route.fulfill({ status: 503, body: '' })
    }
    return route.continue()
  })
  await page.goto('/')
  await page.locator('.menu-start').click()
  const player = page.locator('#table-bgm')
  const errorCode = () => player.evaluate((el: HTMLAudioElement) => el.error?.code ?? 0)
  await expect.poll(errorCode).toBeGreaterThan(0)
  await page.locator('#btn-settings').click()
  await expect.poll(() => failedRequests).toBe(2)
  await expect.poll(errorCode).toBeGreaterThan(0)
  await page.locator('#btn-settings-close').click()
  await page.locator('#btn-settings').click()
  expect(failedRequests).toBe(2)
  unavailable = false
  await page.locator('[data-track=mist]').click()
  await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(.15)
  await expect(player).toHaveCount(1)
})

test('落牌鼓点先响，三只茶宠的回声独立定位，四王炸保留锣声', async ({page}) => {
  await page.goto('/')
  const groups = await page.evaluate(async () => {
    const source = '/src/audio/audio.ts', index = '/src/audio/cues.ts'
    const {createAudio} = await import(source)
    const {CUES, RATE} = await import(index)
    const bus = createAudio()
    bus.unlock()
    const deadline = performance.now() + 8000
    while (bus.getMix().bank !== 'ready' && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve,20))
    }
    const hits: {name?: string; scheduled: number; pan: number}[] = []
    const stereo = AudioContext.prototype.createStereoPanner
    const start = AudioBufferSourceNode.prototype.start
    let last: StereoPannerNode
    try {
      AudioContext.prototype.createStereoPanner = function() { return last = stereo.call(this) }
      AudioBufferSourceNode.prototype.start = function(when=0,offset=0,duration) {
        const name = Object.keys(CUES).find(key => CUES[key][0] === Math.round(offset * RATE))
        hits.push({name, scheduled:when, pan:last.pan.value})
        start.call(this,when,offset,duration)
      }
      return [0,1,2,3,0].map((seat,i) => {
        bus.bomb(i === 4 ? 1000 : 5, seat)
        return hits.splice(0).sort((a,b) => a.scheduled-b.scheduled)
      })
    } finally {
      AudioBufferSourceNode.prototype.start = start
      AudioContext.prototype.createStereoPanner = stereo
      bus.setMuted(true)
    }
  })
  for (const [i, cue] of ['wing','china','wing','charm'].entries()) {
    const hits = groups[i]
    expect(hits.map(hit=>hit.name)).toEqual(['strike',cue])
    expect(hits[1].scheduled - hits[0].scheduled).toBeGreaterThan(.09)
    expect(hits[1].pan).toBeCloseTo([0,.52,0,-.52][i],3)
  }
  expect(groups[4].map(h=>h.name)).toEqual(['strike','boom','gong'])
})

test('首包后暂停传输仍能发牌，静音清空待播动作，完整库到达不重放', async ({page}) => {
  await page.goto('/')
  // 此处隔离网络分包与静音。着色器仍在编译时的首副由后面的进度测试单独覆盖。
  await page.waitForFunction(() => window.__READY__)
  const result = await page.evaluate(async () => {
    const path = '/src/audio/audio.ts'
    const {createAudio} = await import(path)
    const bus = createAudio()
    const nativeFetch = window.fetch
    const bytes = new Uint8Array(await (await nativeFetch('/audio/teahouse-foley.wav')).arrayBuffer())
    const prefix = 96 * 1024
    const start = AudioBufferSourceNode.prototype.start
    const durations: number[] = []
    let finish!: () => void
    let requests = 0
    try {
      window.fetch = async (input, init) => {
        if (typeof input !== 'string' || !input.endsWith('teahouse-foley.wav')) return nativeFetch(input,init)
        requests++
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0,prefix))
            finish = () => {
              controller.enqueue(bytes.slice(prefix))
              controller.close()
            }
          },
        }))
      }
      AudioBufferSourceNode.prototype.start = function(when,offset,duration) {
        durations.push(duration ?? 0)
        start.call(this,when,offset,duration)
      }
      const wait = async (ok:()=>boolean) => {
        const deadline = performance.now()+3000
        while (!ok() && performance.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10))
      }
      bus.unlock()
      bus.deal()
      await wait(() => bus.getMix().samples === 5)
      const compact = bus.getMix()
      bus.inspect(3)
      bus.setMuted(true)
      const silent = bus.getMix()
      finish()
      await wait(() => bus.getMix().bank === 'ready')
      bus.setMuted(false)
      const restored = bus.getMix()
      bus.deal()
      return { compact,silent,restored,full:bus.getMix(),durations,requests }
    } finally {
      window.fetch = nativeFetch
      AudioBufferSourceNode.prototype.start = start
      bus.setMuted(true)
    }
  })
  expect(result.requests).toBe(1)
  expect(result.compact).toMatchObject({bank:'loading',samples:5})
  expect(result.silent).toMatchObject({voices:0,samples:5})
  expect(result.restored).toMatchObject({bank:'ready',samples:5})
  expect(result.full.samples).toBe(10)
  expect(result.durations[0]).toBeLessThan(.5)
  expect(result.durations[5]).toBeGreaterThan(2)
  expect(result.durations.slice(1,5)).toEqual(result.durations.slice(6))
})

test('首帧阻塞后按发牌进度排音，动画结束、换桌、静音或出牌后不补发', async ({page}) => {
  await page.goto('/')
  const results = await page.evaluate(async () => {
    const module = '/src/audio/Foley.ts'
    const {Foley} = await import(module)
    const ctx = new AudioContext()
    const master = ctx.createGain()
    master.gain.value = 0
    master.connect(ctx.destination)
    const fetchFile = window.fetch
    const bytes = new Uint8Array(await (await fetchFile('/audio/teahouse-foley.wav')).arrayBuffer())
    const original = AudioBufferSourceNode.prototype.start
    const logs: number[][] = []
    const bus = new Foley(ctx, master)
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const timestamp = performance.now.bind(performance)
    let elapsed = timestamp()
    try {
      window.fetch = async (input, init) => {
        if (typeof input !== 'string' || !input.endsWith('teahouse-foley.wav')) return fetchFile(input,init)
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { stream = controller },
        }))
      }
      AudioBufferSourceNode.prototype.start = function(when=0,offset,duration=0) {
        logs.push([+(when - this.context.currentTime).toFixed(3),duration])
        original.call(this,when,offset,duration)
      }
      performance.now = () => elapsed
      bus.mix(1,true)
      // 一次网络读取横跨多个事件。仅最后一副可以保留首声。
      bus.deal(1, () => .01)
      bus.deal(1, () => .1)
      elapsed += 820
      stream.enqueue(bytes.slice(0,96*1024))
      const deadline = timestamp()+4000
      while (logs.length < 5 && timestamp()<deadline) await new Promise(resolve=>setTimeout(resolve,10))
      const opening = logs.splice(0)
      stream.enqueue(bytes.slice(96*1024))
      stream.close()
      while (bus.getState().bank !== 'ready' && timestamp()<deadline+2000) await new Promise(resolve=>setTimeout(resolve,10))
      const repeats = logs.length
      const late: number[] = []
      for (const action of ['done','mute','expire','play','tail']) {
        const next = new Foley(ctx, master)
        next.mix(1,true)
        let progress = .05
        next.deal(1, () => progress)
        if (action === 'mute') { next.mix(1,false); next.mix(1,true) }
        if (action === 'done') progress = 1
        if (action === 'expire') elapsed += 1600
        if (action === 'play') next.play(0,1,0)
        if (action === 'tail') progress = .74
        stream.enqueue(bytes.slice())
        stream.close()
        const end = timestamp()+4000
        while (next.getState().bank !== 'ready' && timestamp()<end) await new Promise(resolve=>setTimeout(resolve,10))
        if (next.getState().bank !== 'ready') throw Error('音效库解码超时')
        late.push(logs.splice(0).filter(([,duration])=>duration === .246 || duration === .438 || duration > 2).length)
        next.mix(1,false)
      }
      return {opening,repeats,late}
    } finally {
      delete (performance as Partial<Performance>).now
      AudioBufferSourceNode.prototype.start = original
      window.fetch = fetchFile
      await ctx.close()
    }
  })
  expect(results.opening.map(([,length])=>length)).toEqual([.438,.17,.278,.187,.246])
  expect(results.opening[0][0]).toBe(0)
  expect(results.opening[1][0]).toBeGreaterThan(.11)
  expect(results.opening[4][0]).toBeCloseTo(.83,1)
  expect(results.repeats).toBe(0)
  expect(results.late).toEqual([0,0,0,0,1])
})

test('分享链接直接恢复牌桌时，首击静音不启动播放器，解除静音正常播放', async ({page}) => {
  await page.goto('/')
  await page.locator('.menu-online').click()
  await page.locator('#btn-create').click()
  await page.locator('#seat-0').click()
  await page.locator('#btn-start').click()
  const room = page.locator('#hud-room-code')
  await expect(room).toHaveText(/房间 \d{4}/)
  const code = (await room.innerText()).slice(-4)
  await page.goto('about:blank')
  const requests = new Set<string>()
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path.startsWith('/audio/')) requests.add(path)
  })
  await page.goto('/?room=' + code)
  await expect(room).toHaveText('房间 ' + code)
  const button = page.locator('#btn-mute')
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed','true')
  await expect(page.locator('#table-bgm')).toHaveCount(0)
  expect(requests.size).toBe(0)
  await button.click()
  await expect.poll(async () => (await mix(page)).bank).toBe('ready')
  await expect(page.locator('#table-bgm')).toHaveJSProperty('paused',false)
  // 同一页签先前已经听过配乐，浏览器可能复用媒体缓存。检查解码进度。
  await expect.poll(() => page.locator('#table-bgm').evaluate((el: HTMLAudioElement) =>
    el.currentSrc && new URL(el.currentSrc).pathname === '/audio/misty-bridge.mp3' ? el.currentTime : 0)).toBeGreaterThan(.05)
})

test('贡还掠过声的左右移动、时长与动画方向和倍率一致，静音不排程', async ({page}) => {
  await page.goto('/')
  const moves = await page.evaluate(async () => {
    const url = '/src/audio/audio.ts'
    const { createAudio } = await import(url) as typeof import('../src/audio/audio')
    const bus = createAudio()
    bus.unlock()
    const timeout = performance.now()+7000
    while (bus.getMix().bank !== 'ready' && performance.now()<timeout) await new Promise(r=>setTimeout(r,20))
    const log = new Map<AudioParam, {from: number; to: number; at: number; duration: number}>()
    const origin = AudioParam.prototype.setValueAtTime
    const sweep = AudioParam.prototype.linearRampToValueAtTime
    try {
      AudioParam.prototype.setValueAtTime = function(value,time) {
        if (this.minValue === -1 && this.maxValue === 1) log.set(this,{from:value,at:time,to:0,duration:0})
        return origin.call(this,value,time)
      }
      AudioParam.prototype.linearRampToValueAtTime = function(value,time) {
        const entry = log.get(this)
        if (entry) { entry.to=value; entry.duration=time-entry.at }
        return sweep.call(this,value,time)
      }
      bus.transfer(1,3,.7)
      bus.transfer(3,1,1.5)
      bus.transfer(0,2,1)
      bus.setMuted(true)
      bus.transfer(1,3,1)
      return [...log.values()]
    } finally {
      AudioParam.prototype.setValueAtTime = origin
      AudioParam.prototype.linearRampToValueAtTime = sweep
    }
  })
  expect(moves).toHaveLength(3)
  expect(moves[0].from).toBeGreaterThan(.4)
  expect(moves[0].to).toBeLessThan(-.4)
  expect(moves[1].from).toBe(moves[0].to)
  expect(moves[1].to).toBe(moves[0].from)
  expect(moves[2]).toMatchObject({from:0,to:0})
  expect(moves[1].duration).toBeLessThan(moves[2].duration)
  expect(moves[2].duration).toBeLessThan(moves[0].duration)
})
