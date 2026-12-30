/** 先启动本机开发服务。测试连续点牌、转场与音乐循环，所有数据仅输出到控制台。 */
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH })
const cases = [
  { width: 1440, height: 900, scale: 1, quality: 'high' },
  { width: 390, height: 844, scale: 3, quality: 'medium' },
]

try {
  for (const spec of cases) await play(spec)
} finally {
  await browser.close()
}

async function play({width, height, scale, quality}) {
  const touch = scale > 1
  const page = await browser.newPage({
    viewport: { width, height }, deviceScaleFactor: scale, isMobile: touch, hasTouch: touch,
  })
  page.setDefaultTimeout(18_000)
  const errors = [], loads = {}
  page.on('pageerror', err => errors.push(err.message))
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    // 配乐按 Range 读取，可合法发出多次请求。其余资源只应加载一次。
    if (/\.(glb|wav|bin)$|\/rain\.mp3$/.test(path)) loads[path] = (loads[path] || 0) + 1
  })
  page.on('console', message => {
    if (message.type() === 'error' || /GL_INVALID|invalid operation|shader error/i.test(message.text())) {
      errors.push(message.text().slice(0, 200))
    }
  })
  await page.addInitScript(q => {
    localStorage.setItem('guandan.prefs', JSON.stringify({quality:q, rainVolume:.45, musicTrack:'mist'}))
  }, quality)
  await page.goto('http://127.0.0.1:5173/')
  await page.waitForFunction(q => {
    const avatars = window.__THREE_GAME_DIAGNOSTICS__?.().avatars
    return avatars?.loaded && avatars.usingDetail === (q === 'high')
  }, quality)
  const click = selector => touch ? page.locator(selector).tap() : page.locator(selector).click()
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__.seed(5))
  await click('.menu-start')
  await page.waitForFunction(() => {
    const d = window.__THREE_GAME_DIAGNOSTICS__()
    const music = document.getElementById('table-bgm')
    return d.audioMix.rainPlaying && d.audioMix.bank === 'ready' && d.layout.hitPoints.length === 27 &&
      !d.handDealing && music?.currentSrc.endsWith('/audio/misty-bridge.mp3') && music.currentTime > 1.5
  })

  const initial = await page.evaluate(() => {
    const d = window.__THREE_GAME_DIAGNOSTICS__()
    const gl = document.querySelector('canvas').getContext('webgl2')
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const music = document.getElementById('table-bgm')
    const sample = window.tableSample = {
      stamps: [], start: d.renderer.frame, voices: d.audioMix.samples, loops: 0,
      paused: 0, waiting: 0, stalls: [], active: true,
    }
    let last = music.currentTime, since
    music.addEventListener('waiting', () => {
      sample.waiting++
      since = performance.now()
    })
    music.addEventListener('playing', () => {
      if (since !== undefined) sample.stalls.push(+(performance.now() - since).toFixed(2))
      since = undefined
    })
    function tick(time) {
      if (!sample.active) return
      sample.stamps.push(time)
      if (music.currentTime < last - 1) sample.loops++
      if (music.paused) sample.paused++
      last = music.currentTime
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    return {
      gpu: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
      size: [gl.drawingBufferWidth, gl.drawingBufferHeight], quality: d.quality,
      detail: d.avatars.usingDetail, rain: d.rainVisible, seconds: music.duration,
    }
  })
  const start = Date.now()
  const steps = Math.max(56, Math.ceil((initial.seconds + 10) / 2.4))
  for (let i = 0; i < steps; i++) {
    await click('#btn-view')
    await page.waitForTimeout(310)
    if (!touch) await page.mouse.move(i % 2 ? width * .12 : width * .92, height * .33, {steps:9})
    const target = await page.evaluate(i => window.__THREE_GAME_DIAGNOSTICS__().layout.hitPoints[i%27], i)
    if (touch) await page.touchscreen.tap(target.x, target.y)
    else await page.mouse.click(target.x, target.y)
    assert.deepEqual(await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__().selectedIds), [target.id])
    await page.waitForTimeout(195)
    await click('#btn-clear')
    await click('#btn-sort')
    await page.waitForTimeout(348)
    await click('#btn-hint')
    assert.ok(await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__().selected > 0))
    await page.waitForTimeout(246)
    await click('#btn-clear')
    const remaining = start + (i+1)*2400 - Date.now()
    if (remaining > 0) await page.waitForTimeout(remaining)
    if (i%14 === 13) console.log(quality, i+1, '/', steps)
  }
  const result = await page.evaluate(() => {
    const d = window.__THREE_GAME_DIAGNOSTICS__(), sample = window.tableSample
    sample.active = false
    const times = sample.stamps, elapsed = times.at(-1) - times[0]
    const ms = times.slice(1).map((t,i) => t - times[i]).sort((a,b) => a-b)
    const pct = q => +ms[Math.floor(q * ms.length)].toFixed(2)
    const frames = d.renderer.frame - sample.start
    return {
      seconds: +(elapsed/1000).toFixed(2), frames, fps: +(frames * 1000 / elapsed).toFixed(2),
      p95: pct(.95), p99: pct(.99), worst: +ms.at(-1).toFixed(1), over50: ms.filter(v => v > 50.1).length,
      loops: sample.loops, paused: sample.paused, waiting: sample.waiting, stallMs: sample.stalls,
      rain: d.audioMix.rainPlaying, fxPlayed: d.audioMix.samples - sample.voices,
      activeFX: d.audioMix.voices, cards: d.state.counts[0],
    }
  })
  await click('#btn-hint')
  await click('#btn-play')
  await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__().state.counts[0] < 27)
  const afterPlay = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__().state.counts[0])
  console.log(JSON.stringify({width, height, scale, steps, initial, result, afterPlay, loads, errors}))
  assert.deepEqual(errors, [])
  assert.ok(initial.rain && result.rain && result.loops > 0 && !result.paused)
  assert.ok(result.fxPlayed > 0 && !result.activeFX)
  assert.equal(result.cards, 27)
  for (const count of Object.values(loads)) assert.equal(count, 1)
  await page.close()
}
