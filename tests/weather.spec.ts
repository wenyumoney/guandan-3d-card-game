import { expect, test, type Page } from '@playwright/test'

type Profile = {
  rainVisible: boolean
  audioMix: { rain?: number; rainPlaying?: boolean; rainReady?: boolean; bank?: string; music: number }
  avatars: { loaded: boolean }
  renderer: { calls: number }
}

const read = (p: Page) => p.evaluate((): Profile => (window as any).__THREE_GAME_DIAGNOSTICS__())

test('听雨为独立可选音轨，静音与隐藏页面时停播，前后台切换复用采样', async ({page}) => {
  const errors: string[] = []
  const audioPaths: string[] = []
  page.on('pageerror',error => errors.push(error.message))
  page.on('request',req=>{
    const path = new URL(req.url()).pathname
    if (path.startsWith('/audio/')) audioPaths.push(path)
  })
  await page.goto('/')
  await expect(page.locator('#front-rain')).toHaveAttribute('aria-pressed','false')
  await page.locator('#front-audio').click()
  await page.locator('#front-rain').click()
  await expect.poll(async ()=>(await read(page)).rainVisible).toBe(true)
  expect(audioPaths).toEqual([])
  await page.locator('#front-audio').click()
  await expect.poll(async ()=>(await read(page)).audioMix.rainPlaying).toBe(true)
  expect((await read(page)).audioMix.rain).toBeCloseTo(.45)
  await page.locator('#front-rain').click()
  await expect.poll(async ()=>(await read(page)).audioMix.rainPlaying).toBe(false)
  await expect.poll(async ()=>(await read(page)).rainVisible).toBe(false)
  await page.locator('#front-rain').click()
  await page.locator('.menu-start').click()
  await page.locator('#btn-settings').click()
  await expect(page.locator('#set-rain')).toHaveValue('45')
  await page.locator('#set-rain').fill('23')
  await page.locator('#set-fx').fill('0')
  await page.locator('#set-music').fill('0')
  await expect(page.locator('#rain-label')).toHaveText('23%')
  expect((await read(page)).audioMix.rainPlaying).toBe(true)
  await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{value:true, configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(async ()=>(await read(page)).audioMix.rainPlaying).toBe(false)
  await page.evaluate(() => {
    Reflect.deleteProperty(document,'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(async ()=>(await read(page)).audioMix.rainPlaying).toBe(true)
  expect(audioPaths.filter(url=>url==='/audio/rain.mp3')).toHaveLength(1)
  audioPaths.length=0
  await page.reload()
  await expect(page.locator('#front-rain')).toHaveAttribute('aria-pressed','true')
  await page.locator('.menu-start').click()
  await expect.poll(async ()=>(await read(page)).audioMix.rainPlaying).toBe(true)
  expect((await read(page)).audioMix.rain).toBeCloseTo(.23)
  expect(audioPaths).toEqual(['/audio/rain.mp3'])
  await page.locator('#btn-mute').click()
  expect((await read(page)).audioMix.rainPlaying).toBe(false)
  expect(errors).toEqual([])
})

test('缺少预计算灯光与可选环境声时可以开局，开启减少动态效果时没有雨丝', async ({page})=>{
  let rain = 0
  const errors: string[] = []
  page.on('pageerror',e=>errors.push(e.message))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.route('**/art/teahouse-light.bin', r=>r.abort())
  await page.route('**/audio/rain.mp3', r=>{rain++; return r.fulfill({ status:404,body:'' })})
  await page.goto('/')
  await page.evaluate(()=>(window as any).__THREE_GAME_TEST_HOOKS__.seed(5))
  await page.locator('#front-rain').click()
  await expect.poll(async ()=>(await read(page)).avatars.loaded).toBe(true)
  await page.locator('.menu-start').click()
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await page.locator('#btn-hint').click()
  await expect(page.locator('#btn-play')).toBeEnabled()
  await page.locator('#btn-play').click()
  await expect.poll(async ()=>(await read(page)).renderer.calls).toBeGreaterThan(30)
  await expect.poll(async ()=>(await read(page)).audioMix.bank).toBe('ready')
  const state=await read(page)
  expect(state.rainVisible).toBe(false)
  expect(state.audioMix.rainPlaying).toBe(false)
  expect(rain).toBe(1)
  expect(errors).toEqual([])
})

for (const [width,height] of [[568,320],[390,844]]) {
  test.describe(`听雨触控 ${width} × ${height}`,()=>{
    test.use({hasTouch:true,isMobile:true,viewport:{width,height},deviceScaleFactor:2})
    test('短屏四路滑块均可点按，切低画质保留音频与牌局',async ({page})=>{
      await page.goto('/')
      await page.locator('#front-rain').tap()
      await expect.poll(async ()=>(await read(page)).audioMix.rainPlaying).toBe(true)
      await page.locator('.menu-start').tap()
      await page.locator('#btn-settings').tap()
      const panel=page.locator('#hud-settings')
      await expect(panel).toBeInViewport({ratio:.98})
      expect(await panel.evaluate(e=>e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
      for(const id of ['vol','music','fx','rain']) {
        const slider=page.locator('#set-'+id)
        await expect(slider).toBeInViewport({ratio:.98})
        await slider.tap()
        expect(Number(await slider.inputValue())).toBeCloseTo(50,-1)
      }
      await panel.locator('[data-q="low"]').tap()
      await expect.poll(async ()=>(await read(page)).rainVisible).toBe(false)
      expect((await read(page)).audioMix.rainPlaying).toBe(true)
      await panel.locator('[data-q="medium"]').tap()
      await expect.poll(async ()=>(await read(page)).rainVisible).toBe(true)
      await page.locator('#btn-settings-close').tap()
      await expect(panel).toBeHidden()
    })
  })
}
