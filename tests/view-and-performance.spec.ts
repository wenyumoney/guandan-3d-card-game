import { test, expect } from '@playwright/test'

for (const [width, height, dpr] of [[1440, 900, 1], [844, 390, 3], [390, 844, 3]]) {
  const mobile = dpr > 1
  test.describe(`牌桌 ${width}×${height} DPR ${dpr}`, () => {
    test.use({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: mobile, isMobile: mobile })
    test('GLB 加载、视差、选牌坐标与持续绘制', async ({page}, testInfo) => {
      const errors: string[] = []
      page.on('pageerror', e => errors.push(e.message))
      const asset = page.waitForResponse(r => r.url().endsWith('/models/guardians.glb'))
      await page.goto('/')
      expect((await asset).status()).toBe(200)
      await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
      const press = (selector: string) => mobile ? page.locator(selector).tap() : page.locator(selector).click()
      await press('.menu-start')
      await page.waitForFunction(() => {
        const d = (window as any).__THREE_GAME_DIAGNOSTICS__()
        return d.avatars.loaded && d.avatars.visible && !d.handDealing && d.layout.hitPoints.length === 27
      })
      const diagnostic = () => page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__())
      const initial = await diagnostic()
      expect(initial.layout.avatars.filter(Boolean)).toHaveLength(3)
      const results = await page.evaluate(async () => {
        const canvas = document.querySelector('canvas')!
        const gl = canvas.getContext('webgl2')!
        const info = gl.getExtension('WEBGL_debug_renderer_info')
        const stamps: number[] = []
        const end = performance.now() + 4200
        const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
        while (performance.now() < end) stamps.push(await frame())
        const ms = stamps.slice(1).map((t, i) => t - stamps[i]).sort((a, b) => a - b)
        return {
          surface: [canvas.width, canvas.height], gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
          frames: stamps.length, fps: +(ms.length * 1000 / (stamps.at(-1)! - stamps[0])).toFixed(1),
          p95ms: +ms[Math.floor(ms.length * .95)].toFixed(1),
          calls: (window as any).__THREE_GAME_DIAGNOSTICS__().renderer.calls,
          triangles: (window as any).__THREE_GAME_DIAGNOSTICS__().renderer.triangles,
        }
      })
      console.log('PERF', width, height, JSON.stringify(results))
      await testInfo.attach('frames.json', {body: JSON.stringify(results), contentType: 'application/json'})
      expect(results.frames).toBeGreaterThan(5)
      expect(results.calls).toBeGreaterThan(0)
      expect(results.surface[0]).toBeLessThanOrEqual(Math.max(width,height) * (mobile ? 1.5 : 1))
      await page.screenshot({path:testInfo.outputPath('front.png')})
      await press('#btn-view')
      await page.waitForFunction(() => (window as any).__THREE_GAME_DIAGNOSTICS__().layout.camera[0] > 1.7)
      const angled = await diagnostic()
      expect(Math.abs(angled.layout.avatars[1].cx - initial.layout.avatars[1].cx)).toBeGreaterThan(10)
      for (const p of initial.layout.hitPoints) {
        const now = angled.layout.hitPoints.find((v: {id:string}) => v.id === p.id)
        expect(Math.abs(now.x - p.x) + Math.abs(now.y - p.y)).toBeLessThan(1)
      }
      const first = initial.layout.hitPoints[0]
      if (mobile) await page.touchscreen.tap(first.x, first.y)
      else await page.mouse.click(first.x, first.y)
      expect((await diagnostic()).selectedIds).toEqual([first.id])
      await page.screenshot({path:testInfo.outputPath('angled.png')})
      await press('#btn-view')
      await press('#btn-play')
      expect((await diagnostic()).state.counts[0]).toBe(26)
      expect(errors).toEqual([])
    })
  })
}

test('双配可声明多种牌型，实际出牌遵循所选的五炸', async ({page}, info) => {
  const errors: string[] = []
  page.on('console', msg => { if (/Shader Error|GL_INVALID|CONTEXT_LOST/.test(msg.text())) errors.push(msg.text()) })
  const stateOf = () => page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__())
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('.menu-start').click()
  await page.waitForFunction(() => {
    const d = (window as any).__THREE_GAME_DIAGNOSTICS__()
    return !d.handDealing && d.layout.hitPoints.length === 27
  })
  const pts = await page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__().layout.hitPoints
    .filter((p: {id:string;rank:string}) => p.rank === '6' || p.id.startsWith('H-2-')))
  expect(pts).toHaveLength(5)
  for (const p of pts) await page.mouse.click(p.x,p.y)
  const choice = page.locator('#combo-choice')
  await expect(choice).toBeVisible()
  await choice.selectOption('bomb-6-5')
  const lights = (await stateOf()).lights
  await page.locator('#btn-play').click()
  const state = await page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__().state)
  expect(state.tableType).toBe('bomb')
  expect(state.counts[0]).toBe(22)
  await expect(choice).toBeHidden()
  await page.waitForFunction(() => {
    const d = (window as any).__THREE_GAME_DIAGNOSTICS__()
    return d.impacts.length === 1 && d.audioMix.lastCue === 'strike'
  })
  const contact = await stateOf()
  expect(contact.lights).toBe(lights)
  expect(contact.impacts).toEqual([[0,1.14]])
  await page.waitForTimeout(153)
  await page.screenshot({path:info.outputPath('bomb.png')})
  await expect.poll(async () => (await stateOf()).impacts.length).toBe(0)
  expect(errors).toEqual([])
})

test('减少动态效果不等待飞牌，保留选牌、出牌和落桌声', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/')
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('.menu-start').click()
  const read = () => page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__())
  await page.waitForFunction(() => window.__READY__ === true)
  const d = await read()
  expect(d.handDealing).toBe(false)
  expect(d.layout.hitPoints.length).toBe(27)
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await expect.poll(async () => (await read()).audioMix.bank).toBe('ready')
  const {x,y} = (await read()).layout.hitPoints[0]
  await page.mouse.click(x,y)
  await page.locator('#btn-play').click()
  const after = await read()
  expect(after.audioMix.lastCue).toBe('tap2')
  expect(after.state.counts[0]).toBe(26)
  expect(after.impacts).toEqual([])
})

test('触屏模拟端图形上下文恢复，保留选牌并可继续落牌', async ({browser, baseURL}) => {
  const page = await browser.newPage({baseURL, isMobile:true, hasTouch:true,
    viewport:{width:390,height:844},deviceScaleFactor:3})
  try {
    const errors: string[] = []
    page.on('pageerror',e=>errors.push(e.message))
    await page.goto('/')
    await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
    await expect(page.locator('#menu.live')).toBeVisible()
    await page.locator('.menu-start').tap()
    await expect(page.locator('#btn-hint')).toBeEnabled()
    const state = () => page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__())
    await expect.poll(async () => (await state()).handDealing).toBe(false)
    await page.locator('#btn-hint').tap()
    const selected = (await state()).selectedIds
    expect(selected.length).toBeGreaterThan(0)
    const outcome = await page.evaluate(async () => {
      const c = document.querySelector('canvas')!
      const ext = c.getContext('webgl2')?.getExtension('WEBGL_lose_context')
      if (!ext) return 'unsupported'
      return new Promise<string>(resolve => {
        const timer = setTimeout(()=>resolve('timeout'),10000)
        c.addEventListener('webglcontextlost', e => {
          e.preventDefault()
          setTimeout(()=>ext.restoreContext(),350)
        }, {once:true})
        c.addEventListener('webglcontextrestored', () => {
          clearTimeout(timer)
          resolve('restored')
        }, {once:true})
        ext.loseContext()
      })
    })
    test.skip(outcome === 'unsupported','该浏览器不提供模拟 WebGL 上下文丢失的扩展')
    expect(outcome).toBe('restored')
    await expect.poll(async () => (await state()).renderer.calls).toBeGreaterThan(60)
    expect((await state()).selectedIds).toEqual(selected)
    await page.locator('#btn-play').tap()
    await expect.poll(async () => (await state()).state.counts[0]).toBe(27-selected.length)
    expect(errors).toEqual([])
  } finally {
    await page.close()
  }
})

test('从 2 逐级到 A 时回收旧级牌和配牌纹理，保留通用牌面', async ({page}) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const api = '/src/render/textures.ts'
    const { setPrintLevel, cardFaceTexture, tableFaceTexture } = await import(api)
    const ranks = ['2','3','4','5','6','7','8','9','10','J','Q','K','A']
    let reclaimed = 0
    let ordinaryReclaimed = false
    const plain = { id:'C-10-1', rank:'10', suit:'C' }
    const initial = cardFaceTexture(plain)
    initial.addEventListener('dispose', () => { ordinaryReclaimed = true })
    let reused = true
    for (const rank of ranks) {
      setPrintLevel(rank)
      const wild = { id:'H-'+rank+'-1', rank, suit:'H' }
      const level = cardFaceTexture(wild,'配')
      const prints = [level,...ranks.map(label => tableFaceTexture(wild,label))]
      prints.forEach(t => t.addEventListener('dispose', () => reclaimed++))
      setPrintLevel(rank)
      reused &&= level === cardFaceTexture(wild,'配')
    }
    return { reclaimed, ordinaryReclaimed, reused, same:initial === cardFaceTexture(plain) }
  })
  expect(result).toEqual({ reclaimed:12*14, ordinaryReclaimed:false, reused:true, same:true })
})

test('小屏长昵称按文本显示，双下结算居中且不越界', async ({ browser,baseURL }) => {
  const page = await browser.newPage({baseURL,isMobile:true,hasTouch:true,viewport:{width:568,height:320}})
  try {
    await page.goto('/')
    await page.waitForFunction(() => window.__READY__)
    const layout = await page.evaluate(async () => {
      const url = '/src/ui/Result.ts'
      const { displayResult, resultForSeat } = await import(url)
      const names = ['<i>竹子</i>', '云杉的第一场牌局', '江南的第三场晚风', '西湖亭上的一只鸟']
      const result = resultForSeat([0,2,1,3],names,0,'8',{winner:null,levels:['J','10']},true)
      document.querySelector('#menu')!.remove()
      const root = document.getElementById('hud-banner')!
      displayResult(root,result,()=>{})
      const el = root.firstElementChild as HTMLElement
      await Promise.all(el.getAnimations().map(a => a.finished))
      const r = el.getBoundingClientRect()
      return {
        label:el.querySelector('li')?.textContent, tags:el.querySelectorAll('i').length,
        center:[Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)],
        clipped:el.clientHeight < el.scrollHeight || el.clientWidth < el.scrollWidth,
        inside:r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
      }
    })
    expect(layout).toEqual({label:'头游<i>竹子</i>', tags:0, center:[284,160], clipped:false, inside:true})
  } finally {
    await page.close()
  }
})

test.describe('手机端的级牌声明', () => {
  test.use({ viewport:{width:844,height:390}, hasTouch:true, isMobile:true, deviceScaleFactor:3 })

  test('三张真级牌和两张红桃级牌可选五炸或三带对，实际出牌按所选声明执行', async ({page},info) => {
    const errors: string[] = []
    page.on('pageerror',e => errors.push(e.message))
    await page.goto('/')
    await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(292))
    await page.locator('.menu-start').tap()
    await page.waitForFunction(() => {
      const d = (window as any).__THREE_GAME_DIAGNOSTICS__()
      return !d.handDealing && d.layout.hitPoints.length === 27 && d.avatars.loaded
    })
    const points = await page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__().layout.hitPoints
      .filter((p:{rank:string}) => p.rank === '2'))
    expect(points).toHaveLength(5)
    for (const point of points) await page.touchscreen.tap(point.x, point.y)
    const choice = page.locator('#combo-choice')
    await expect(choice).toBeVisible()
    await choice.selectOption('bomb-16-5')
    await expect(choice).toHaveValue('bomb-16-5')
    await choice.selectOption('triple_pair-16-5')
    await expect(choice).toHaveValue('triple_pair-16-5')
    await page.locator('#btn-play').tap()
    const state = await page.evaluate(() => (window as any).__THREE_GAME_DIAGNOSTICS__().state)
    expect(state.tableType).toBe('triple_pair')
    expect(state.counts[0]).toBe(22)
    await expect(choice).toBeHidden()
    await page.waitForTimeout(415)
    await page.screenshot({path:info.outputPath('mobile-declaration.png')})
    expect(errors).toEqual([])
  })
})
