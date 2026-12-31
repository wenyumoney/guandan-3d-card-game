import { test, expect, type Page } from '@playwright/test'

type Debug = Omit<typeof window, '__THREE_GAME_DIAGNOSTICS__'> & {
  __THREE_GAME_DIAGNOSTICS__(): {
    renderer: { calls: number; triangles: number }
    avatars: { visible: boolean; loaded: boolean; detailedReady: boolean; usingDetail: boolean; yaw: (number | null)[] }
    state: { counts: number[] }
    selectedIds: string[]
    quality: string
    handDealing: boolean
    audioMix: { lastCue: string; bank: string; samples: number }
    layout: {
      camera: number[]
      avatars: ({ h: number; w: number; cx: number; cy: number } | null)[]
      hitPoints: { id: string }[]
    }
  }
}

const read = (page: Page) => page.evaluate(() => (window as Debug).__THREE_GAME_DIAGNOSTICS__())

async function swipe(page: Page, width: number, height: number, touch: boolean) {
  const vertical = width < height
  const point = (t: number) => ({
    x: width * (vertical ? .5 : .59 + .192 * t),
    y: height * (vertical ? .59 + .192 * t : .5),
  })
  if (!touch) {
    const a = point(0), b = point(1)
    await page.mouse.move(a.x,a.y)
    await page.mouse.down()
    await page.mouse.move(b.x,b.y,{ steps: 12 })
    await page.mouse.up()
    return
  }
  const cdp = await page.context().newCDPSession(page)
  try {
    for (let i = 0; i <= 8; ++i) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: i ? 'touchMove' : 'touchStart',
        touchPoints: [{ ...point(i / 8), id: 1 }],
      })
    }
  } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
  }
}

test('快速切换茶宠时，在下一绘制帧前也可连续命中封面模型', async ({page}) => {
  await page.setViewportSize({width:1440, height:900})
  await page.goto('/')
  await expect(page.locator('#menu.live')).toBeVisible()
  await page.locator('.menu-gallery-btn').click()
  await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(true)
  // 在同一事件循环中回到封面并连续点击角色，稳定重现两帧之间的快速输入。
  const choices = await page.evaluate(() => {
    const names: (string | null)[] = []
    const menu = document.getElementById('menu')!
    for (const index of [1,2,0,2,1,0]) {
      menu.querySelector<HTMLButtonElement>('.gallery-close')?.click()
      const point = (window as Debug).__THREE_GAME_DIAGNOSTICS__().layout.avatars[index]!
      const target = document.elementFromPoint(point.cx,point.cy)
      target?.dispatchEvent(new MouseEvent('click', { bubbles:true, clientX:point.cx, clientY:point.cy }))
      names.push(menu.querySelector('.gallery h2')?.textContent ?? null)
    }
    return names
  })
  expect(choices).toEqual(['听竹','照霞','望月','照霞','听竹','望月'])
})

for (const [width,height] of [[1440,900],[844,390],[390,844],[568,320]]) {
  const mobile = width < 900
  test.describe(`茶宠 ${width}×${height}`, () => {
    test.use({ viewport: {width,height}, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2 : 1 })
    test('直接点三维角色、从大厅返回、保持转屏后的拾取坐标', async ({page}) => {
      await page.goto('/')
      await expect(page.locator('#menu.live')).toBeVisible()
      const button = (css: string) => mobile ? page.locator(css).tap() : page.locator(css).click()
      await button('.menu-online')
      await button('#btn-back')
      for (const [index, name] of ['望月','听竹','照霞'].entries()) {
        await page.waitForFunction(() => {
          const d = (window as Debug).__THREE_GAME_DIAGNOSTICS__()
          return d.layout.avatars.filter(Boolean).length === 3 && d.layout.camera[2] < 9
        })
        const box = (await read(page)).layout.avatars[index]!
        const [x,y] = width < height ? [width-box.cy, box.cx] : [box.cx,box.cy]
        if (mobile) await page.touchscreen.tap(x,y)
        else await page.mouse.click(x,y)
        await expect(page.locator('.gallery h2')).toHaveText(name)
        await button('.gallery-close')
      }
    })
    if (mobile) test('茶宠旋转不被第二根手指的移动或抬起打断', async ({page}) => {
      await page.goto('/')
      await page.locator('.menu-gallery-btn').tap()
      const yaw = async () => (await read(page)).avatars.yaw[0]!
      await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(true)
      const before = await yaw()
      const vertical = width < height
      const point = (fraction: number, id = 1) => ({
        x: width * (vertical ? .5 : fraction), y: height * (vertical ? fraction : .5), id,
      })
      const cdp = await page.context().newCDPSession(page)
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: ReturnType<typeof point>[]) =>
        cdp.send('Input.dispatchTouchEvent', {type, touchPoints})
      try {
        await touch('touchStart', point(.51))
        await touch('touchMove', point(.61))
        await expect.poll(yaw).toBeGreaterThan(before + .6)
        const held = await yaw()
        // 触屏会隐式捕获第二指。它的 lostpointercapture 不应终止仍在进行的首指操作。
        await touch('touchStart', point(.61), point(.86,2))
        await touch('touchMove', point(.61), point(.91,2))
        await touch('touchEnd', point(.91,2))
        expect(await yaw()).toBeCloseTo(held)
        await touch('touchMove', point(.77))
        await expect.poll(yaw).toBeGreaterThan(held + .9)
      } finally {
        await touch('touchEnd')
        await cdp.detach()
      }
    })
    test('实时旋转、三种互动音效、近看与恢复对局', async ({page}, info) => {
      const errors: string[] = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('console', line => {
        if (/THREE.WebGLProgram: Shader Error|GL_INVALID|CONTEXT_LOST/.test(line.text())) errors.push(line.text())
      })
      let bank = 0
      page.on('request', req => { if (req.url().endsWith('teahouse-foley.wav')) bank++ })
      const press = (css: string) => mobile ? page.locator(css).tap() : page.locator(css).click()
      await page.goto('/')
      await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
      await expect(page.locator('.menu-gallery-btn')).toBeInViewport()
      await press('.menu-gallery-btn')
      await expect(page.locator('.gallery-tip')).toContainText('拖动')
      await expect.poll(async () => (await read(page)).audioMix.bank).toBe('ready')
      await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(true)
      await expect.poll(async () => (await read(page)).renderer.triangles).toBeGreaterThan(25000)
      await expect(page.locator('canvas')).toHaveCount(1)
      const first = await read(page)
      const hero = first.layout.avatars[0]!
      expect(first.layout.avatars.filter(Boolean)).toHaveLength(1)
      expect(hero.h).toBeGreaterThan(.61 * Math.min(width, height))
      expect(hero.cy - hero.h/2).toBeGreaterThan(-.02 * Math.min(width,height))
      await page.screenshot({path:info.outputPath('rabbit.png')})
      // 仅切换鉴赏姿势，收展时保持旋转角和同一幅场景。
      const fan = page.locator('.gallery-fan')
      await expect(fan).toBeInViewport()
      await press('.gallery-fan')
      await expect(fan).toHaveText('展牌')
      await expect(fan).toHaveAttribute('aria-pressed','true')
      await expect.poll(async () => (await read(page)).audioMix.lastCue).toBe('tap3')
      await page.waitForTimeout(770)
      await page.screenshot({path:info.outputPath('inset.png')})
      expect((await read(page)).avatars.yaw[0]).toBe(first.avatars.yaw[0])
      await press('.gallery-fan')
      await expect(fan).toHaveText('收牌')
      await expect.poll(async () => (await read(page)).audioMix.lastCue).toBe('flick2')
      await swipe(page, width, height, mobile)
      await expect.poll(async () => (await read(page)).avatars.yaw[0]!).toBeGreaterThan(first.avatars.yaw[0]! + .65)
      await page.screenshot({path:info.outputPath('turn.png')})
      for (const [seat, sound] of ['china','jade','charm'].entries()) {
        const selector = `[data-guardian="${seat+1}"]`
        await press(selector)
        await expect(page.locator(selector)).toHaveAttribute('aria-pressed','true')
        const count = (await read(page)).audioMix.samples
        await press('.gallery-stage')
        await expect.poll(async () => (await read(page)).audioMix.samples).toBeGreaterThan(count)
        const d = await read(page)
        expect(d.audioMix.lastCue).toBe(sound)
        expect(d.layout.avatars[seat]).toBeTruthy()
        expect(d.layout.avatars.filter(Boolean)).toHaveLength(1)
      }
      await press('.gallery-zoom')
      await expect.poll(async () => (await read(page)).layout.camera[2]).toBeLessThan(first.layout.camera[2] - 1.15)
      await page.screenshot({path:info.outputPath('detail.png')})
      await press('.gallery-fan')
      if (mobile) await press('.gallery-close')
      else await page.keyboard.press('Escape')
      await expect(page.locator('.gallery')).toHaveCount(0)
      await expect(page.locator('.menu-start')).toBeVisible()
      await press('.menu-start')
      await expect.poll(async () => {
        const d = await read(page)
        return !d.handDealing && d.layout.hitPoints.length === 27 && d.avatars.visible
      }).toBe(true)
      expect((await read(page)).layout.avatars.filter(Boolean)).toHaveLength(3)
      expect((await read(page)).layout.camera[2]).toBeGreaterThan(9)
      expect(bank).toBe(1)
      expect(errors).toEqual([])
    })
  })
}

test('两档模型均不可用时仍有临时角色，可离开鉴赏并开局', async ({ page }) => {
  await page.route(/\/models\/guardians(?:-detail)?\.glb$/, route => route.abort())
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('.menu-gallery-btn').click()
  await expect(page.locator('.gallery-tip')).toContainText('载入失败')
  await page.locator('.gallery-close').click()
  await page.locator('.menu-start').click()
  await expect.poll(async () => (await read(page)).layout.hitPoints.length).toBe(27)
  const fallback = await read(page)
  expect(fallback.avatars.loaded).toBe(false)
  expect(fallback.layout.avatars.filter(Boolean)).toHaveLength(3)
})

test('鉴赏的延迟响应不可重排牌桌或清除选牌，普通开局无需精细模型', async ({page}) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let requests = 0
  await page.route('**/models/guardians-detail.glb',async route => {
    requests++
    await gate
    await route.continue()
  })
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await expect.poll(async () => (await read(page)).avatars.loaded).toBe(true)
  expect(requests).toBe(0)
  await page.locator('.menu-gallery-btn').click()
  await expect.poll(() => requests).toBe(1)
  await page.locator('[data-guardian="3"]').click()
  await page.locator('.gallery-close').click()
  await page.locator('.menu-start').click()
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await expect.poll(async () => (await read(page)).handDealing).toBe(false)
  await page.locator('#btn-hint').click()
  const before = await read(page)
  const response = page.waitForResponse(r=>r.url().endsWith('/models/guardians-detail.glb'))
  release()
  expect((await response).status()).toBe(200)
  await expect.poll(async () => (await read(page)).avatars.detailedReady).toBe(true)
  const after = await read(page)
  expect(after.avatars.yaw).toEqual(before.avatars.yaw)
  expect(after.avatars.usingDetail).toBe(false)
  expect(after.layout.hitPoints.length).toBe(27)
  await expect(page.locator('#btn-play')).toBeEnabled()
  await page.locator('#btn-play').click()
  await expect.poll(async () => (await read(page)).layout.hitPoints.length).toBeLessThan(27)
})

test('对局中切换高画质保留选牌，回中档后释放绘制开销，重新开启共用模型', async ({page}) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  let files = 0
  page.on('request', req => { if (req.url().endsWith('guardians-detail.glb')) files++ })
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await expect(page.locator('#menu.live')).toBeVisible()
  await page.locator('.menu-start').click()
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await expect.poll(async () => (await read(page)).handDealing).toBe(false)
  await page.locator('#btn-hint').click()
  const before = await read(page)
  expect(before.selectedIds.length).toBeGreaterThan(0)
  expect(files).toBe(0)
  for (const q of ['high', 'medium', 'high']) {
    await page.locator('.qual [data-q="' + q + '"]:visible').click()
    await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(q === 'high')
    if (q === 'high') {
      await expect.poll(async () => (await read(page)).renderer.triangles).toBeGreaterThan(before.renderer.triangles + 85000)
    } else {
      await expect.poll(async () => (await read(page)).renderer.triangles).toBeLessThan(before.renderer.triangles + 15000)
    }
    const after = await read(page)
    expect(after.quality).toBe(q)
    expect(after.avatars.yaw).toEqual(before.avatars.yaw)
    expect(after.selectedIds).toEqual(before.selectedIds)
    expect(after.layout.hitPoints).toHaveLength(27)
  }
  expect(files).toBe(1)
  await page.locator('#btn-play').click()
  await expect.poll(async () => (await read(page)).state.counts[0]).toBe(27-before.selectedIds.length)
  expect(errors).toEqual([])
})

test('高画质下载失败时保留实时茶宠与牌桌，切档后允许重试', async ({page}) => {
  let attempts = 0
  await page.route('**/models/guardians-detail.glb', async route => {
    attempts++
    if (attempts === 1) await route.abort()
    else await route.continue()
  })
  const failed = page.waitForEvent('console', {predicate: msg => msg.text().includes('精细模型未能载入')})
  await page.addInitScript(() => localStorage.setItem('guandan.prefs', JSON.stringify({ quality:'high' })))
  await page.goto('/')
  await failed
  await expect(page.locator('#menu.live')).toBeVisible()
  expect((await read(page)).avatars.usingDetail).toBe(false)
  await page.locator('.menu-start').click()
  await expect.poll(async () => (await read(page)).layout.hitPoints.length).toBe(27)
  await page.locator('.qual [data-q="medium"]:visible').click()
  await page.locator('.qual [data-q="high"]:visible').click()
  await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(true)
  expect(attempts).toBe(2)
})

test('基础模型首次失败后点茶宠名重试，精细版与封面随后恢复', async ({page}) => {
  let recover = false
  let retries = 0
  await page.route('**/models/guardians.glb', async route => {
    if (!recover) return route.abort()
    retries++
    await route.continue()
  })
  await page.route('**/models/guardians-detail.glb', route => recover ? route.continue() : route.abort())
  await page.goto('/')
  await page.locator('.menu-gallery-btn').click()
  await expect(page.locator('.gallery-tip')).toContainText('载入失败')
  await expect(page.locator('.gallery-fan')).toBeDisabled()
  recover = true
  await page.locator('[data-guardian="1"]').click()
  await page.locator('[data-guardian="2"]').click()
  await expect(page.locator('.gallery-tip')).toContainText('拖动')
  await expect(page.locator('.gallery-fan')).toBeEnabled()
  await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(true)
  await page.locator('.gallery-close').click()
  await expect(page.locator('#menu.live')).toBeVisible()
  expect((await read(page)).avatars.usingDetail).toBe(false)
  expect(retries).toBe(1)
})

test('开局缺少基础模型，网络恢复后重选高画质保留手牌和选牌', async ({page}) => {
  let recover = false
  await page.route('**/models/guardians.glb', route => recover ? route.continue() : route.abort())
  await page.route('**/models/guardians-detail.glb', route => recover ? route.continue() : route.abort())
  await page.addInitScript(() => localStorage.setItem('guandan.prefs', JSON.stringify({quality: 'high'})))
  const failed = page.waitForEvent('console', {predicate: msg => msg.text().includes('茶宠模型未能载入')})
  await page.goto('/')
  await failed
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(5))
  await page.locator('.menu-start').click()
  await expect.poll(async () => (await read(page)).layout.hitPoints.length).toBe(27)
  await page.locator('#btn-hint').click()
  const before = await read(page)
  expect(before.avatars.loaded).toBe(false)
  expect(before.selectedIds.length).toBeGreaterThan(0)
  recover = true
  await page.locator('.qual [data-q="high"]:visible').click()
  await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(true)
  const after = await read(page)
  expect(after.selectedIds).toEqual(before.selectedIds)
  expect(after.layout.avatars).toHaveLength(3)
  await page.locator('#btn-play').click()
  await expect.poll(async () => (await read(page)).state.counts[0]).toBe(27-before.selectedIds.length)
})

test('普通模型只收到 HTTP 206 时，桌面鉴赏能独立载入精细角色', async ({page}) => {
  await page.route('**/models/guardians.glb', route => route.fulfill({
    status:206, headers:{'Content-Type':'model/gltf-binary','Content-Range':'bytes 0-15/1679400'},
    body:Buffer.from('glTF\x02\x00\x00\x00\x48\xa0\x19\x00abcd','latin1'),
  }))
  await page.goto('/')
  await page.locator('.menu-gallery-btn').click()
  await expect.poll(async () => (await read(page)).avatars.usingDetail).toBe(true)
  await expect(page.locator('.gallery-fan')).toBeEnabled()
  expect((await read(page)).layout.avatars.filter(Boolean)).toHaveLength(1)
})

test('两次截短的 HTTP 200 只显示轻量角色，切回前台后换回正式模型并保留选牌', async ({ page }) => {
  let attempts = 0
  let healthy = false
  const faults: string[] = []
  page.on('console', msg => {
    if (msg.text().includes('茶宠模型文件不完整')) faults.push(msg.text())
  })
  await page.route('**/models/guardians.glb', route => {
    attempts++
    return healthy ? route.continue() : route.fulfill({
      status:200, contentType:'model/gltf-binary',
      body:Buffer.from('glTF\x02\x00\x00\x00\x48\xa0\x19\x00abcdefgh','latin1'),
    })
  })
  await page.goto('/')
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(5))
  await page.locator('.menu-start').click()
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await expect.poll(() => faults.length).toBe(2)
  await page.locator('#btn-hint').click()
  const before = await read(page)
  expect(before.avatars.loaded).toBe(false)
  expect(before.layout.avatars.filter(Boolean)).toHaveLength(3)
  expect(before.selectedIds.length).toBeGreaterThan(0)

  healthy = true
  // 模拟可见状态恢复时浏览器连续发出两种通知，网络请求仍走回环服务器。
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
  })
  await expect.poll(async () => (await read(page)).avatars.loaded).toBe(true)
  expect(attempts).toBe(3)
  const after = await read(page)
  expect(after.selectedIds).toEqual(before.selectedIds)
  expect(after.layout.hitPoints).toHaveLength(27)
  await page.locator('#btn-play').click()
  await expect.poll(async () => (await read(page)).state.counts[0]).toBe(27-before.selectedIds.length)
})
