import { expect, test, type Page } from '@playwright/test'

// Chromium 触屏仿真。UA 只用于走微信入口，实际缺失的能力在下方逐项模拟。
test.use({
  viewport: { width: 412, height: 915 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 12; HUAWEI; wv) AppleWebKit/537.36 Chrome/87.0.4280.141 Mobile Safari/537.36 MicroMessenger/8.0',
})

type Box = { w: number; h: number; cx: number; cy: number; valid: boolean }
type Scene = {
  renderer: { calls: number; frame: number }
  handDealing: boolean
  selectedIds: string[]
  state: { counts: number[] }
  avatars: { visible: boolean; loaded: boolean; usingStandby: boolean; modelStatus: string }
  layout: { viewport: { w: number; h: number }; hand: Box; avatars: Box[] }
}

async function enter(page: Page) {
  await page.locator('.menu-online').tap()
  await page.locator('#player-name').fill('触屏验证')
  await page.locator('#btn-create').tap()
  await page.locator('#seat-0').tap()
  await page.locator('#btn-start').tap()
  await expect(page.locator('#lobby')).toHaveCount(0)
}

async function tableReady(page: Page) {
  await page.waitForFunction(() => {
    const s = window.__THREE_GAME_DIAGNOSTICS__!() as Scene
    return window.__READY__ && s.avatars.loaded && s.avatars.visible && s.layout.hand.valid &&
      !s.handDealing && s.renderer.calls > 60 && s.layout.avatars.length === 3
  }, undefined, { timeout: 16000 })
  await expect(page.locator('#preparing')).toHaveCount(0)
}

// 在同一渲染帧直接取回 WebGL 颜色缓冲。即使 DOM 里有操作按钮，网格数据也存在，
// 空白画布或全部丢失的纹理仍然会导致断言失败。采样区域使用牌与动物的实际投影。
async function painted(page: Page) {
  return page.evaluate(() => new Promise<number[]>(resolve => requestAnimationFrame(() => {
    const {layout} = window.__THREE_GAME_DIAGNOSTICS__!() as Scene
    const gl = document.querySelector('canvas')!.getContext('webgl2')!
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
    const sx = w / layout.viewport.w, sy = h / layout.viewport.h
    function ratio(box: Box, match: (r: number, g: number, b: number) => boolean) {
      const width = Math.round(.8 * sx * box.w), height = Math.round(.8 * sy * box.h)
      const pixels = new Uint8Array(width * height * 4)
      gl.readPixels(Math.round(sx * box.cx - width/2), Math.round(h - sy * box.cy - height/2),
        width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      let points = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (match(pixels[i],pixels[i+1],pixels[i+2])) points++
      }
      return points / (width * height)
    }
    const white = (r: number, g: number, b: number) => r > 165 && g > 157 && b > 138
    const [rabbit, owl, cat] = layout.avatars
    resolve([ratio(layout.hand, white), ratio(rabbit, white),
      ratio(owl, (r,g,b) => r > 154 && g > 88 && b < 106),
      ratio(cat, (r,g,b) => r > 127 && g < 99 && b < 80)])
  })))
}

test('安卓内置浏览器没有 roundRect、解压或浮点渲染扩展时，竖屏联机仍能画出三只茶宠与手牌', async ({page}, info) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', e => {
    if (/GL_INVALID|INVALID_OPERATION|Shader Error/i.test(e.text())) errors.push(e.text().slice(0,120))
  })
  await page.addInitScript(() => {
    Object.defineProperty(CanvasRenderingContext2D.prototype, 'roundRect', { value: undefined })
    Object.defineProperty(window, 'DecompressionStream', { value: undefined })
    const original = WebGL2RenderingContext.prototype.getExtension
    WebGL2RenderingContext.prototype.getExtension = function(name: string) {
      return name.startsWith('EXT_color_buffer') ? null : Reflect.apply(original, this, [name])
    }
  })
  await page.goto('/')
  await enter(page)
  await tableReady(page)
  const [hand, rabbit, owl, cat] = await painted(page)
  expect(hand).toBeGreaterThan(.25)
  expect(rabbit).toBeGreaterThan(.065)
  expect(owl).toBeGreaterThan(.006)
  expect(cat).toBeGreaterThan(.065)
  await page.screenshot({path:info.outputPath('portrait-online.png')})
  // 模拟内置浏览器收起工具栏后延迟调整容器，故意不派发 window.resize。
  await page.locator('#app').evaluate(app => { app.style.width = '822px' })
  await expect.poll(() => page.evaluate(() =>
    (window.__THREE_GAME_DIAGNOSTICS__!() as Scene).layout.viewport.w)).toBe(822)
  expect((await painted(page))[0]).toBeGreaterThan(.25)
  expect(errors).toEqual([])
})

test('并行编译标志不返回且封面模型首次失败时，坐上牌桌后恢复模型，首帧不会卡住', async ({page}) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  let recover = false, attempts = 0
  await page.route('**/models/guardians.glb', route => {
    if (!recover) return route.abort()
    attempts++
    return route.continue()
  })
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype
    const original = gl.getProgramParameter
    gl.getProgramParameter = function(program, name) {
      if (name === 0x91b1) {
        const root = document.documentElement
        root.dataset.probes = String(Number(root.dataset.probes || 0) + 1)
        return false
      }
      return Reflect.apply(original, this, [program, name])
    }
  })
  const failure = page.waitForEvent('console', { predicate: msg => msg.text().includes('茶宠模型未能载入') })
  await page.goto('/')
  await failure
  recover = true
  await enter(page)
  await tableReady(page)
  expect(attempts).toBe(1)
  expect((await painted(page))[0]).toBeGreaterThan(.25)
  const probes = await page.evaluate(() => Number(document.documentElement.dataset.probes || 0))
  expect(probes).toBeLessThan(250)
  expect(errors).toEqual([])
})

test('微信首个茶宠下载挂起时继续联机发牌，超时后自动换成完整模型', async ({page}) => {
  let attempts = 0
  let finishFirst!: () => void
  const gate = new Promise<void>(resolve => { finishFirst = resolve })
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  await page.route('**/models/guardians.glb', async route => {
    attempts++
    if (attempts === 1) {
      await gate
      // 浏览器可能已经取消。即便迟到的请求还能交回，也不应替换第二次成功的角色。
      await route.continue().catch(() => {})
    } else await route.continue()
  })
  try {
    await page.goto('/', {waitUntil:'domcontentloaded'})
    await expect.poll(() => attempts).toBe(1)
    await enter(page)
    await page.waitForFunction(() => {
      const d = window.__THREE_GAME_DIAGNOSTICS__!() as Scene
      return d.avatars.visible && d.layout.hand.valid && !d.handDealing &&
        d.layout.avatars.length === 3 && d.layout.avatars.every(box => box?.valid)
    }, undefined, {timeout:4500})
    const getState = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!() as Scene)
    expect((await getState()).avatars.loaded).toBe(false)
    const pixels = await painted(page)
    expect(pixels[0]).toBeGreaterThan(.25)
    expect(pixels[1]).toBeGreaterThan(.045)
    expect(pixels[2]).toBeGreaterThan(.003)
    expect(pixels[3]).toBeGreaterThan(.045)
    await tableReady(page)
    expect(attempts).toBe(2)
    finishFirst()
    expect((await getState()).avatars.loaded).toBe(true)
    expect(errors).toEqual([])
  } finally {
    finishFirst()
  }
})

test('微信两次获取 GLB 都失败时，改由兼容地址读取完整网格并保留联机手牌', async ({page}, info) => {
  const faults: string[] = []
  page.on('pageerror', error => faults.push(error.message))
  let requests = 0
  let fallback = 0
  await page.route('**/models/guardians.glb', route => {
    requests++
    return route.fulfill({status: 206, headers:{'Content-Range':'bytes 0-7/1679400'}, body:'glTF....'})
  })
  // 初次和重新入桌时都拿到截短的 GLB，独立入口必须使用另一种传输机制。
  await page.route('**/compat/guardians.bin', route => {
    fallback++
    expect(route.request().resourceType()).toBe('xhr')
    return route.continue()
  })
  await page.goto('/')
  await enter(page)
  await expect.poll(() => fallback).toBe(1)
  await tableReady(page)
  const scene = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!() as Scene)
  expect(scene.avatars).toMatchObject({loaded:true, visible:true, usingStandby:false, modelStatus:'standard'})
  expect(scene.layout.avatars.every(box => box.valid)).toBe(true)
  const [hand, rabbit, owl, cat] = await painted(page)
  expect(hand).toBeGreaterThan(.25)
  expect(rabbit).toBeGreaterThan(.065)
  expect(owl).toBeGreaterThan(.006)
  expect(cat).toBeGreaterThan(.065)
  await page.screenshot({path:info.outputPath('recovered-table.png')})
  expect([requests,fallback]).toEqual([2,1])
  expect(faults).toEqual([])
})

test('兼容原件也不完整时留在轻量模型，设置中手动重载不破坏选牌', async ({page}) => {
  const read = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!() as Scene)
  const retry = page.locator('#btn-retry-model')
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  let count = 0
  await page.route('**/models/guardians.glb', route => route.abort())
  await page.route('**/compat/guardians.bin', async route => {
    count++
    if (count === 1) {
      return route.fulfill({status:200, body:Buffer.from('glTF\x02\x00\x00\x00\x48\xa0\x19\x00abcdefgh','latin1')})
    }
    const data = await (await route.fetch()).body()
    await gate
    await route.fulfill({status:206, body:data, headers:{'Content-Range': 'bytes 0-'+(data.length-1)+'/'+data.length}})
  })
  try {
    await page.goto('/')
    await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(5))
    await page.locator('.menu-start').tap()
    await expect.poll(() => count).toBe(1)
    await expect.poll(async () => (await read()).avatars.modelStatus).toBe('standby')
    await expect(page.locator('#btn-hint')).toBeEnabled()
    await page.locator('#btn-hint').tap()
    const before = await read()
    expect(before.selectedIds.length).toBeGreaterThan(0)
    expect(before.avatars.usingStandby).toBe(true)
    await page.locator('#btn-settings').tap()
    const status = page.locator('#mobile-model-state')
    await expect(status).toHaveText('临时模型')
    await expect(retry).toBeEnabled()
    await retry.tap()
    await expect.poll(() => count).toBe(2)
    await expect(retry).toBeDisabled()
    await expect(status).toHaveText('载入角色中')
    expect((await read()).avatars.modelStatus).toBe('loading')
    // 网络和前台事件可能紧挨着发生，必须与按钮重试共用同一请求。
    await page.evaluate(() => {
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    release()
    await tableReady(page)
    await expect(retry).toBeHidden()
    await expect(status).toHaveText('标准模型')
    expect(count).toBe(2)
    expect((await read()).selectedIds).toEqual(before.selectedIds)
    await page.locator('#btn-settings-close').tap()
    await page.locator('#btn-play').tap()
    await expect.poll(async () => (await read()).state.counts[0]).toBe(27-before.selectedIds.length)
  } finally { release() }
})

test('手机停留在封面时也能自动恢复，随后的鉴赏和回桌继续使用正式网格', async ({page}) => {
  let ordinary = 0, compatible = 0
  await page.route('**/models/guardians.glb', route => {
    ordinary++
    return route.abort()
  })
  await page.route('**/compat/guardians.bin', route => {
    compatible++
    return route.continue()
  })
  await page.goto('/')
  const state = () => page.evaluate(() => (window.__THREE_GAME_DIAGNOSTICS__!() as Scene).avatars.modelStatus)
  await expect(page.locator('#menu.live')).toBeVisible()
  expect(await state()).toBe('standard')
  await page.locator('.menu-gallery-btn').tap()
  await expect.poll(state).toBe('detail')
  await page.locator('.gallery-close').tap()
  await enter(page)
  await tableReady(page)
  expect(await state()).toBe('standard')
  expect([ordinary,compatible]).toEqual([2,1])
})
